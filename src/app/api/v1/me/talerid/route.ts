// DELETE /v1/me/talerid — отвязать Taler ID. ТЗ §15, O-7.
//
// Привязка в `/v1` не выносится: согласие даёт провайдер в браузере. Отвязка
// наша, и у неё одно условие — у аккаунта должен остаться пароль, иначе
// человек запер бы себя снаружи.

import { cabinetError, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { unlinkTalerId } from "@/lib/account/settings-service";

export async function DELETE() {
  const user = await sessionUser({ scope: "account" });
  if (!user) return unauthorized();

  try {
    await unlinkTalerId(user.id);
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ unlinked: true });
}
