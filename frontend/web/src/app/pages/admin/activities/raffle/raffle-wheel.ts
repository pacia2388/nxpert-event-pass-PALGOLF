import { Component, computed, input, signal } from '@angular/core';
import { WheelSlice, rotationFor } from './wheel-math';

const COLORS = [
  '#2f6fb5',
  '#e0a526',
  '#3a9d6b',
  '#c8553d',
  '#7b5ea7',
  '#2a9bb0',
  '#d9779e',
  '#5f7d2e',
];

interface SlicePath {
  d: string;
  color: string;
  name: string;
  label: string;
  labelTransform: string;
  labelAnchor: 'start' | 'middle' | 'end';
}

/** One SVG raffle wheel. The draw happens on the server; spinTo() only animates to the result. */
@Component({
  selector: 'app-raffle-wheel',
  templateUrl: './raffle-wheel.html',
  styleUrl: './raffle-wheel.scss',
})
export class RaffleWheelComponent {
  readonly slices = input.required<WheelSlice[]>();
  readonly rotation = signal(0);
  readonly spinning = signal(false);
  readonly duration = signal(5000);
  private finish: (() => void) | null = null;

  protected readonly dense = computed(() => this.slices().length > 60);

  protected readonly paths = computed<SlicePath[]>(() => {
    const slices = this.slices();
    const n = slices.length;
    if (n === 0) return [];
    const size = 360 / n;
    const showLabels = n <= 100;
    return slices.map((s, i) => {
      const a0 = i * size;
      const a1 = (i + 1) * size;
      const mid = a0 + size / 2;
      const flipLabel = mid > 180;
      return {
        d: n === 1 ? 'M100 2 A98 98 0 1 1 99.99 2 Z' : sector(a0, a1),
        // Neighbours never share a colour (an odd count would put two equal ones at the seam).
        color: COLORS[(i === n - 1 && n % COLORS.length === 1 ? 1 : i) % COLORS.length],
        name: s.name,
        label: showLabels ? shorten(s.name, n) : '',
        labelTransform:
          n === 1
            ? 'translate(100 60)'
            : `rotate(${mid - 90} 100 100) translate(190 100)${flipLabel ? ' rotate(180)' : ''}`,
        labelAnchor: n === 1 ? 'middle' : flipLabel ? 'start' : 'end',
      };
    });
  });

  /**
   * Spins to one slice of this person (picked at random when they have several) for `ms`.
   * Resolves when the wheel really stops (transitionend), so a shortened animation (reduced
   * motion) never leaves the winner waiting; a timer covers a missed event.
   */
  spinTo(participantId: number, ms = 5000): Promise<void> {
    const slices = this.slices();
    const own = slices
      .map((s, i) => (s.participantId === participantId ? i : -1))
      .filter((i) => i >= 0);
    if (!own.length) return Promise.resolve();
    const index = own[Math.floor(Math.random() * own.length)];
    // More turns for longer spins so the speed looks the same.
    const turns = Math.max(3, Math.round(ms / 900));
    this.duration.set(ms);
    this.spinning.set(true);
    this.rotation.set(rotationFor(this.rotation(), index, slices.length, turns, Math.random()));
    return new Promise((done) => {
      const timer = setTimeout(() => this.stopped(), ms + 600);
      this.finish = () => {
        clearTimeout(timer);
        this.finish = null;
        this.spinning.set(false);
        done();
      };
    });
  }

  protected stopped(): void {
    this.finish?.();
  }
}

// A pie slice from angle a0 to a1 (degrees clockwise from the top) on a 200x200 view box.
function sector(a0: number, a1: number): string {
  const p = (a: number) => {
    const r = ((a - 90) * Math.PI) / 180;
    return `${(100 + 98 * Math.cos(r)).toFixed(3)} ${(100 + 98 * Math.sin(r)).toFixed(3)}`;
  };
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M100 100 L${p(a0)} A98 98 0 ${large} 1 ${p(a1)} Z`;
}

function shorten(name: string, count: number): string {
  const max = count > 60 ? 8 : count > 30 ? 10 : count > 12 ? 14 : 20;
  const characters = Array.from(name);
  return characters.length > max ? characters.slice(0, max - 1).join('') + '…' : name;
}
