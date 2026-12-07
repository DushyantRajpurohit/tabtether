// Page transition: "navigate". Chrome's own 2px load line runs across the top while the old
// page dims and lifts; on the new page the line completes and fades. The adapter runs leave()
// in parallel with the fetch, so this adds almost no latency.
import { gsap } from 'gsap';
import { ease, prefersReducedMotion } from './env';

const bar = () => document.getElementById('navbar') as HTMLElement | null;
const main = () => document.getElementById('main');

export function playLeave() {
  const b = bar();
  if (prefersReducedMotion() || !b) return Promise.resolve();
  return Promise.resolve(gsap.timeline()
    .set(b, { autoAlpha: 1, scaleX: 0 })
    .to(b, { scaleX: 0.8, duration: 0.55, ease: ease.soft }, 0)
    .to(main(), { autoAlpha: 0, y: -8, duration: 0.4, ease: ease.soft }, 0));
}

export function playEnter() {
  const b = bar();
  if (prefersReducedMotion() || !b) return Promise.resolve();
  return Promise.resolve(gsap.timeline()
    .fromTo(main(), { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.6, ease: ease.out, clearProps: 'transform,opacity,visibility' }, 0)
    .to(b, { scaleX: 1, duration: 0.3, ease: ease.soft }, 0)
    .to(b, { autoAlpha: 0, duration: 0.3 }, 0.25));
}
