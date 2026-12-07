// Adapted from Magic UI Border Beam under the accompanying MIT license.
// https://magicui.design/docs/components/border-beam
import { createRoot } from 'react-dom/client';
import { motion } from 'motion/react';

function BorderBeam({ size = 100, duration = 10, delay = 0 }) {
  return (
    <div className="src-magicui-beam-mask">
      <motion.div
        className="src-magicui-beam"
        style={{
          width: size,
          offsetPath: `rect(0 auto auto 0 round ${size}px)`,
        }}
        initial={{ offsetDistance: '0%' }}
        animate={{ offsetDistance: ['0%', '100%'] }}
        transition={{ repeat: Infinity, ease: 'linear', duration, delay: -delay }}
      />
    </div>
  );
}

const media = matchMedia('(prefers-reduced-motion: reduce)');
const states = new Map();

function update(state) {
  const active = state.visible && !document.hidden && !media.matches;
  if (active && !state.root) {
    state.root = createRoot(state.layer);
    state.root.render(<BorderBeam delay={state.delay} />);
  } else if (!active && state.root) {
    state.root.unmount();
    state.root = null;
  }
}

const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const state = states.get(entry.target);
    state.visible = entry.isIntersecting;
    update(state);
  }
});

document.querySelectorAll('.hero-arena, #home .countdown-row, .live-hero, .portal-hero, .player-main .player-card').forEach((host, index) => {
  const layer = document.createElement('div');
  layer.className = 'src-magicui-layer';
  layer.setAttribute('aria-hidden', 'true');
  host.classList.add('src-magicui-surface');
  host.append(layer);
  states.set(host, { layer, root: null, visible: false, delay: index * 4 });
  observer.observe(host);
});

function updateAll() {
  for (const state of states.values()) update(state);
}

media.addEventListener('change', updateAll);
document.addEventListener('visibilitychange', updateAll);
