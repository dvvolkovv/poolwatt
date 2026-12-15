// Кто узнаёт о ходе сессии PLWT — раздел 6.3 поручения, §15.
//
// Слушатель один: терминал станции, на котором эту сессию создали. Водитель
// смотрит в свой кошелёк Trientes, а не к нам, поэтому второго адресата нет.
//
// Ничего здесь не бросает и зовётся только после коммита: терминал, который
// пропустил событие, покажет верное при следующей загрузке, а упавшее
// уведомление не должно уронить принятое удержание.

import { plwtChannel, publish } from "@/lib/exchange/realtime";
import type { PlwtSessionView } from "./hold-service";

export type PlwtEvent =
  | "plwt.hold.accepted"
  | "plwt.tick"
  | "plwt.captured"
  | "plwt.stopping"
  | "plwt.settled";

export async function notifyPlwtSession(
  type: PlwtEvent,
  session: PlwtSessionView,
): Promise<void> {
  try {
    await publish(plwtChannel(session.id), type, { session: terminalView(session) });
  } catch {
    // Экран, пропустивший событие, покажет верное на следующей загрузке.
  }
}

/**
 * Что видит терминал. Код сессии в событие не кладётся: он уже нарисован на
 * экране, который это событие слушает, а в шине ему делать нечего.
 */
function terminalView(session: PlwtSessionView): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...session };
  delete rest.code;
  return rest;
}
