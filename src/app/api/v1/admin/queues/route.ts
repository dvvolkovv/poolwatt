// GET /v1/admin/queues — ТЗ §9, O-7.
//
// Что ждёт решения оператора платформы, одним ответом: заявки на листинг,
// заявки о строительстве, подрядчики, карточки пунктов, возвращённые чеки и
// материалы партнёров. До этого прогона ответ складывался из шести страниц,
// поэтому очередь нельзя было ни раздать между людьми, ни поставить на
// расписание, ни показать внешней системе контроля.
//
// Число здесь — то же самое, которое печатает карточка панели: считает его
// `readAdminQueues`, и второго счёта быть не должно.

import { forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readAdminQueues } from "@/lib/admin/overview";

export async function GET() {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const queues = await readAdminQueues();
  const waiting = Object.values(queues).reduce((sum, n) => sum + n, 0);
  return ok({ queues, waiting });
}
