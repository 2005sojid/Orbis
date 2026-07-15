/**
 * Game-style keyboard navigation for the map: WASD move · Q/E rotate · R/F tilt,
 * smooth while held, plus Escape to dismiss the current selection.
 *
 * Returns a cleanup that removes every listener and stops the animation frame.
 */
import type { Map as MlMap } from 'maplibre-gl';
import { useStore } from '../state/store';

// Keyed on ev.code (physical key), not ev.key, so it works under any keyboard
// layout (a Cyrillic ЙЦУКЕН layout would otherwise make W/A/S/D report ц/ф/ы/в).
const NAV_CODES = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF'];

export function installKeyboardNav(map: MlMap): () => void {
  const pressed = new Set<string>();
  // The nav loop only runs while a key is actually held. Keeping a permanent
  // rAF alive would wake the main thread ~60×/s for the whole session and stop
  // an idle tab from ever throttling down.
  let navRaf = 0;
  const navStep = () => {
    if (pressed.size === 0) {
      navRaf = 0;
      return;
    }
    let dx = 0;
    let dy = 0;
    if (pressed.has('KeyW')) dy -= 12;
    if (pressed.has('KeyS')) dy += 12;
    if (pressed.has('KeyA')) dx -= 12;
    if (pressed.has('KeyD')) dx += 12;
    if (dx || dy) map.panBy([dx, dy], { duration: 0 });
    if (pressed.has('KeyQ')) map.setBearing(map.getBearing() - 2);
    if (pressed.has('KeyE')) map.setBearing(map.getBearing() + 2);
    if (pressed.has('KeyR')) map.setPitch(Math.min(78, map.getPitch() + 1.5));
    if (pressed.has('KeyF')) map.setPitch(Math.max(0, map.getPitch() - 1.5));
    navRaf = requestAnimationFrame(navStep);
  };
  const startNav = () => {
    if (!navRaf) navRaf = requestAnimationFrame(navStep);
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    const el = ev.target as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
    if (ev.key === 'Escape') {
      useStore.getState().clearSelected();
      return;
    }
    if (NAV_CODES.includes(ev.code)) {
      pressed.add(ev.code);
      startNav();
      ev.preventDefault();
    }
  };
  const onKeyUp = (ev: KeyboardEvent) => pressed.delete(ev.code);
  // Losing focus (alt-tab) means the matching keyup never arrives — clear held
  // keys so the camera doesn't keep drifting after the user comes back.
  const onBlur = () => pressed.clear();
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  return () => {
    if (navRaf) cancelAnimationFrame(navRaf);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  };
}
