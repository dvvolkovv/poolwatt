import { type Page } from "@playwright/test";

/**
 * На сколько точек что-нибудь **видимое** вылезает за край экрана.
 *
 * Прямоугольник узла обрезается всеми предками, которые прячут выступающее:
 * метка на карте у правого края формально выходит за экран, но карта её
 * обрезает, и ни потянуть страницу, ни увидеть эту метку нельзя. Считать её
 * переполнением — гонять себя за призраком.
 */
export async function overflow(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    let worst = 0;
    let who = "";
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;

      let left = r.left;
      let right = r.right;
      for (
        let parent = el.parentElement;
        parent && left < right;
        parent = parent.parentElement
      ) {
        if (getComputedStyle(parent).overflowX === "visible") continue;
        const pr = parent.getBoundingClientRect();
        left = Math.max(left, pr.left);
        right = Math.min(right, pr.right);
      }
      if (left >= right) continue;

      const out = Math.max(right - vw, -left);
      if (out > worst) {
        worst = out;
        who = `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 120);
      }
    }
    return { out: Math.round(Math.max(0, worst)), who };
  });
}
