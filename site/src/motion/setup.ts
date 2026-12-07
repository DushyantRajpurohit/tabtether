// Global motion and behavior for this site: runs once on the client, before the first page.
import { onPage } from '../engine';

export function setupMotion() {
  // Copy buttons, everywhere.
  onPage(() => {
    const off: (() => void)[] = [];
    document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => {
      const label = b.textContent;
      const click = async () => {
        try { await navigator.clipboard.writeText(b.dataset.copy!); b.textContent = 'Copied'; b.setAttribute('data-done', ''); }
        catch { b.textContent = 'Select it'; }
        setTimeout(() => { b.textContent = label; b.removeAttribute('data-done'); }, 1500);
      };
      b.addEventListener('click', click);
      off.push(() => b.removeEventListener('click', click));
    });
    return () => off.forEach((f) => f());
  });
}
