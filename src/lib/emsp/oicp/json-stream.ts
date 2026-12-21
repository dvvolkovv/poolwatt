// Разбор тела хаба потоком: запись выдаётся наружу, тело в памяти не остаётся.
//
// Зачем это есть. В OICP 2.3 у `pullEvseData` нет постраничного обхода: хаб
// отвечает всем каталогом в одном теле. Замер 20 декабря: 500 тыс. точек — 311
// МиБ тела и 1,6 ГиБ кучи, 600 тыс. — кучи не хватило, миллион — `RangeError:
// Invalid string length`, то есть тело не становится строкой JavaScript вовсе.
// Предел длины строки V8 кучей не лечится, и `await response.text()` поэтому
// заменить нечем, кроме разбора по ходу.
//
// Устройство в одну строку: **дерево ответа строится целиком, кроме элементов
// отмеченных массивов** — такой элемент достраивается, уходит в обработчик и в
// родителя не кладётся. В конце от тела остаётся конверт с пустыми списками, а
// каждая запись живёт ровно столько, сколько её обрабатывают.
//
// Две вещи, которые легко сломать правкой:
//
//   * **Сама запись разбирается `JSON.parse`, а не руками.** Руками разбирается
//     только конверт — он крошечный. Запись же определяет деньги и координаты:
//     разбор, «почти как JSON.parse», тихо испортил бы цену. Границы записи
//     находятся обходом кавычек и скобок, а значение из найденного куска
//     делает `JSON.parse`.
//   * **Обёртка оператора отдаётся живой ссылкой.** В OICP сторона лежит не в
//     записи, а в обёртке `OperatorEvseData`, и хаб вправе прислать
//     `OperatorID` после массива записей. Поэтому обработчик получает ссылку на
//     недостроенный объект, а не его снимок; решение, что делать с ещё
//     неназванной стороной, принимает вызывающий (`sync.ts` придерживает такие
//     записи).

/** Тело не по JSON или оборвано. Для выгрузки это отказ, а не «пусто». */
export class JsonStreamError extends Error {}

export type StreamedRecord = {
  value: unknown;
  /** Обёртка записи — живая ссылка на недостроенный объект. */
  parent: Record<string, unknown> | null;
};

export type JsonStreamOptions = {
  /**
   * Хвосты путей отмеченных массивов: `["EvseData", "OperatorEvseData", "*",
   * "EvseDataRecord"]`. `*` — любой номер элемента массива. Сверяется хвост,
   * потому что конверт Hubject приходит и в обёртке `content`, и в `result`, и
   * плоским.
   */
  paths: readonly (readonly string[])[];
  onRecord: (record: StreamedRecord) => void | Promise<void>;
};

export type JsonStreamResult = {
  /** Тело без отмеченных записей: по нему видно, что именно пришло. */
  envelope: unknown;
  records: number;
};

type Frame = {
  kind: "object" | "array";
  value: Record<string, unknown> | unknown[];
  /** Элементы уходят в обработчик, а не в массив. */
  watched: boolean;
  /** Ближайший объект-родитель: в нём лежит `OperatorID`. */
  parentObject: Record<string, unknown> | null;
  /** Номер следующего элемента массива — он же часть пути. */
  index: number;
  pendingKey: string | null;
  /** Был ли у контейнера родитель: по нему снимается звено пути. */
  nested: boolean;
};

type State = "value" | "key-or-end" | "key" | "colon" | "comma-or-end" | "done";

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);
const NUMBER_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/;
/** Чем число может кончиться: только этим и концом тела. */
const DELIMITERS = new Set([" ", "\t", "\n", "\r", ",", "]", "}"]);

/** Нужно больше данных: сколько есть — не весь токен. */
const MORE = Symbol("more");

class Parser {
  private buf = "";
  private pos = 0;
  private state: State = "value";
  private readonly stack: Frame[] = [];
  private readonly path: (string | number)[] = [];
  private envelope: unknown = undefined;
  private started = false;
  private count = 0;

  constructor(private readonly options: JsonStreamOptions) {}

  async write(text: string): Promise<void> {
    this.buf += text;
    await this.run(false);
  }

  async end(): Promise<JsonStreamResult> {
    await this.run(true);
    if (!this.started) throw new JsonStreamError("Тело пустое: разбирать нечего");
    if (this.state !== "done" || this.stack.length > 0) {
      throw new JsonStreamError("Тело оборвано посреди значения");
    }
    return { envelope: this.envelope, records: this.count };
  }

  /* ─────────────────────────── разбор ─────────────────────────── */

  private async run(final: boolean): Promise<void> {
    for (;;) {
      this.skipWhitespace();
      if (this.pos >= this.buf.length) {
        this.compact();
        return;
      }
      this.started = true;
      const char = this.buf[this.pos];

      switch (this.state) {
        case "done":
          throw new JsonStreamError(`После тела идёт лишнее: ${this.sample()}`);

        case "key-or-end":
        case "key": {
          if (char === "}" && this.state === "key-or-end") {
            this.pos += 1;
            await this.close("object");
            break;
          }
          if (char !== '"') {
            throw new JsonStreamError(`Ключ объекта не строка: ${this.sample()}`);
          }
          const key = this.readString(final);
          if (key === MORE) {
            this.compact();
            return;
          }
          this.top("object").pendingKey = key;
          this.state = "colon";
          break;
        }

        case "colon":
          if (char !== ":") throw new JsonStreamError(`Ожидалось двоеточие: ${this.sample()}`);
          this.pos += 1;
          this.state = "value";
          break;

        case "comma-or-end": {
          const frame = this.stack[this.stack.length - 1];
          if (!frame) throw new JsonStreamError(`Лишнее после тела: ${this.sample()}`);
          if (char === ",") {
            this.pos += 1;
            this.state = frame.kind === "object" ? "key" : "value";
            break;
          }
          if (char === "}" && frame.kind === "object") {
            this.pos += 1;
            await this.close("object");
            break;
          }
          if (char === "]" && frame.kind === "array") {
            this.pos += 1;
            await this.close("array");
            break;
          }
          throw new JsonStreamError(`Ожидалась запятая или конец: ${this.sample()}`);
        }

        case "value": {
          const frame = this.stack[this.stack.length - 1];
          if (char === "]" && frame?.kind === "array" && frame.index === 0) {
            this.pos += 1;
            await this.close("array");
            break;
          }
          // Запись отмеченного массива разбирается целиком и родным разбором.
          if (frame?.watched && (char === "{" || char === "[")) {
            const extent = this.readValueExtent(final);
            if (extent === MORE) {
              this.compact();
              return;
            }
            await this.deliver(this.parseRecord(extent));
            break;
          }
          if (char === "{" || char === "[") {
            this.pos += 1;
            this.open(char === "{" ? "object" : "array");
            break;
          }
          const value = this.readScalar(final);
          if (value === MORE) {
            this.compact();
            return;
          }
          await this.deliver(value);
          break;
        }
      }
    }
  }

  /* ─────────────────────────── контейнеры ─────────────────────────── */

  private open(kind: "object" | "array"): void {
    const parent = this.stack[this.stack.length - 1];
    const nested = parent !== undefined;
    if (parent) {
      this.path.push(parent.kind === "array" ? parent.index : (parent.pendingKey as string));
    }

    const parentObject = parent
      ? parent.kind === "object"
        ? (parent.value as Record<string, unknown>)
        : parent.parentObject
      : null;

    this.stack.push({
      kind,
      value: kind === "object" ? {} : [],
      watched: kind === "array" && this.watchedHere(),
      parentObject,
      index: 0,
      pendingKey: null,
      nested,
    });
    this.state = kind === "object" ? "key-or-end" : "value";
  }

  private async close(kind: "object" | "array"): Promise<void> {
    const frame = this.top(kind);
    this.stack.pop();
    if (frame.nested) this.path.pop();
    await this.deliver(frame.value);
  }

  private async deliver(value: unknown): Promise<void> {
    const frame = this.stack[this.stack.length - 1];
    if (!frame) {
      this.envelope = value;
      this.state = "done";
      return;
    }

    if (frame.kind === "array") {
      if (frame.watched) {
        this.count += 1;
        await this.options.onRecord({ value, parent: frame.parentObject });
      } else {
        (frame.value as unknown[]).push(value);
      }
      frame.index += 1;
    } else {
      const key = frame.pendingKey;
      if (key === null) throw new JsonStreamError("Значение без ключа");
      (frame.value as Record<string, unknown>)[key] = value;
      frame.pendingKey = null;
    }
    this.state = "comma-or-end";
  }

  private top(kind: "object" | "array"): Frame {
    const frame = this.stack[this.stack.length - 1];
    if (!frame || frame.kind !== kind) {
      throw new JsonStreamError(`Скобки не сходятся: ${this.sample()}`);
    }
    return frame;
  }

  /** Совпал ли путь только что открытого массива с отмеченным. */
  private watchedHere(): boolean {
    // Звено самого массива в `path` уже лежит: `open` кладёт его до сверки.
    const full = this.path;

    return this.options.paths.some((pattern) => {
      if (pattern.length > full.length) return false;
      const tail = full.slice(full.length - pattern.length);
      return pattern.every((step, i) =>
        step === "*" ? typeof tail[i] === "number" : tail[i] === step,
      );
    });
  }

  /* ─────────────────────────── токены ─────────────────────────── */

  private skipWhitespace(): void {
    while (this.pos < this.buf.length && WHITESPACE.has(this.buf[this.pos])) this.pos += 1;
  }

  private compact(): void {
    if (this.pos > 0) {
      this.buf = this.buf.slice(this.pos);
      this.pos = 0;
    }
  }

  private sample(): string {
    return JSON.stringify(this.buf.slice(this.pos, this.pos + 24));
  }

  private readString(final: boolean): string | typeof MORE {
    let at = this.pos + 1;
    for (;;) {
      if (at >= this.buf.length) {
        if (!final) return MORE;
        throw new JsonStreamError("Строка не закрыта до конца тела");
      }
      const char = this.buf[at];
      if (char === '"') break;
      if (char === "\\") {
        at += 2;
        continue;
      }
      if (char < " ") throw new JsonStreamError("Управляющий знак внутри строки");
      at += 1;
    }

    const raw = this.buf.slice(this.pos, at + 1);
    this.pos = at + 1;
    // **Собственная копия, а не срез куска.** `slice` в V8 даёт SlicedString,
    // которая держит ссылку на родителя, — и `OperatorName` в 18 знаков,
    // попавший в конверт, удерживал в памяти весь кусок тела, из которого
    // вырезан. На миллионе точек это 1,25 ГиБ живого набора при конверте в 14
    // тысяч знаков (найдено снимком кучи 21.12). `JSON.parse` строит строку
    // заново, и заодно это те же правила экранирования, что у записей.
    return unescape(raw);
  }

  /** Число, `true`, `false`, `null`. */
  private readScalar(final: boolean): unknown | typeof MORE {
    const char = this.buf[this.pos];

    if (char === '"') return this.readString(final);

    for (const [word, value] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (char !== word[0]) continue;
      const slice = this.buf.slice(this.pos, this.pos + word.length);
      if (slice === word) {
        this.pos += word.length;
        return value;
      }
      if (!final && word.startsWith(slice)) return MORE;
      throw new JsonStreamError(`Не значение JSON: ${this.sample()}`);
    }

    if (char === "-" || (char >= "0" && char <= "9")) {
      const rest = this.buf.slice(this.pos);
      const match = NUMBER_RE.exec(rest);
      if (!match) {
        if (!final) return MORE;
        throw new JsonStreamError(`Не число: ${this.sample()}`);
      }
      // Число кончилось только тогда, когда за ним стоит разделитель. Иначе
      // это либо обрыв на границе куска («-0» и «.5» — одно число), либо число
      // не по JSON («01»), и отличает их только конец тела.
      const next = rest[match[0].length];
      if (next === undefined || !DELIMITERS.has(next)) {
        if (!final) return MORE;
        if (next !== undefined) throw new JsonStreamError(`Не число: ${this.sample()}`);
      }
      this.pos += match[0].length;
      return Number(match[0]);
    }

    throw new JsonStreamError(`Не значение JSON: ${this.sample()}`);
  }

  /**
   * Границы записи отмеченного массива: обход кавычек и скобок, без разбора
   * содержимого. Возвращает кусок текста целиком или `MORE`.
   */
  private readValueExtent(final: boolean): string | typeof MORE {
    let depth = 0;
    let at = this.pos;
    let inString = false;

    for (; at < this.buf.length; at += 1) {
      const char = this.buf[at];
      if (inString) {
        if (char === "\\") at += 1;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) {
          const raw = this.buf.slice(this.pos, at + 1);
          this.pos = at + 1;
          return raw;
        }
        if (depth < 0) throw new JsonStreamError(`Скобки не сходятся: ${this.sample()}`);
      }
    }

    if (!final) return MORE;
    throw new JsonStreamError("Запись оборвана до конца тела");
  }

  private parseRecord(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new JsonStreamError(
        `Запись не по JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** Строка JSON родным разбором: и правила экранирования, и своя память. */
function unescape(raw: string): string {
  try {
    const value = JSON.parse(raw);
    if (typeof value !== "string") throw new Error("не строка");
    return value;
  } catch {
    throw new JsonStreamError("Строка экранирована не по JSON");
  }
}

/**
 * Разобрать тело потоком. Куски — байты ответа `fetch` (или строки в тестах);
 * многобайтные знаки на границе кусков склеивает `TextDecoder`.
 */
export async function streamJson(
  chunks: AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>,
  options: JsonStreamOptions,
): Promise<JsonStreamResult> {
  const parser = new Parser(options);
  const decoder = new TextDecoder("utf-8");

  for await (const chunk of chunks) {
    const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    if (text) await parser.write(text);
  }
  const tail = decoder.decode();
  if (tail) await parser.write(tail);

  return parser.end();
}
