// GET/POST /v1/listing-applications/{id}/documents — документы KYB §4, US-01, O-7.
//
// Загрузка файла, а не ссылки: до этого прогона `/v1` принимал только адреса
// уже где-то выложенных документов, то есть подать заявку без браузера было
// нельзя. Приём тот же, что у материалов сети (`POST /v1/partners/{id}/content`):
// multipart, и тип файла определяется по его первым байтам, а не по тому, что
// сказал отправитель.
//
// Денег и энергии это не двигает, поэтому ключа идемпотентности нет: повтор
// добавит второй файл, и его видно в списке.

import type { NextRequest } from "next/server";
import {
  fail,
  forbidden,
  notFound,
  ok,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { DocumentError, MAX_DOCUMENT_BYTES } from "@/lib/exchange/listing-docs";
import {
  ListingError,
  addDocument,
  openApplicationFor,
} from "@/lib/exchange/listing-service";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser({ scope: "read" });
  if (!user) return unauthorized();

  const { id } = await params;
  const access = await openApplicationFor({ applicationId: id, user });
  if (access.status === "not-found") return notFound("Application not found");
  if (access.status === "forbidden") return forbidden();

  return ok({ documents: access.documents });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const access = await openApplicationFor({ applicationId: id, user });
  if (access.status === "not-found") return notFound("Application not found");
  if (access.status === "forbidden") return forbidden();

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("Send the document as multipart/form-data", 415);
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return fail('The "file" part must be the document itself', 400);
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    return fail(`The document is over the ${MAX_DOCUMENT_BYTES} byte limit`, 413);
  }

  try {
    const { application, document } = await addDocument({
      applicationId: id,
      filename: file.name || "document",
      bytes: Buffer.from(await file.arrayBuffer()),
      actorUserId: user.id,
    });
    return ok({ document, documents: application.documents }, 201);
  } catch (err) {
    if (err instanceof DocumentError || err instanceof ListingError) {
      return fail(err.message, 400);
    }
    throw err;
  }
}
