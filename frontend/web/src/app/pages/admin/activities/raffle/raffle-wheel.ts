import {
  Component,
  ElementRef,
  OnDestroy,
  computed,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  FAST_SPIN_FRACTION,
  WheelSlice,
  nearbyParticipantIndices,
  rotationFor,
  slicePosition,
  spinProgress,
} from './wheel-math';

const NEARBY_NAMES = 30;
const LENS_INNER_RADIUS = 98;
const LENS_OUTER_RADIUS = 145;
const LENS_NAME_LENGTH = 41;
const LENS_FONT = '650 4.6px system-ui, sans-serif';
let nextWheelId = 0;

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
  lensNameLength: number | null;
}

interface LensWedgeShape {
  path: string;
  labelPoint: string;
  angle: number;
  buffer: boolean;
  labelRange?: { start: number; end: number };
}

/** One SVG raffle wheel. The draw happens on the server; spinTo() only animates to the result. */
@Component({
  selector: 'app-raffle-wheel',
  imports: [NgTemplateOutlet],
  templateUrl: './raffle-wheel.html',
  styleUrl: './raffle-wheel.scss',
})
export class RaffleWheelComponent implements OnDestroy {
  readonly slices = input.required<WheelSlice[]>();
  private readonly hoverPanel = viewChild<ElementRef<HTMLDivElement>>('hoverPanel');
  protected readonly displayedRotation = signal(0);
  protected readonly spinning = signal(false);
  protected readonly showFixedFocus = signal(true);
  protected readonly lensFont = LENS_FONT;
  protected readonly lensClipId = `raffle-lens-${++nextWheelId}`;
  private finish: (() => void) | null = null;

  protected readonly hovered = signal<{
    angle: number;
    x: number;
    y: number;
    diameter: number;
    clipBottom: number;
    labelX: number;
    labelY: number;
  } | null>(null);
  private readonly dismissHover = () => this.clearHover();
  protected readonly dense = computed(() => this.slices().length > 60);
  // The magnifier reads the full name even when wedges are too thin for inline labels.
  protected readonly showLabels = computed(() => this.slices().length <= 100);

  protected readonly paths = computed<SlicePath[]>(() => {
    const slices = this.slices();
    const n = slices.length;
    if (n === 0) return [];
    const size = 360 / n;
    const showLabels = this.showLabels();
    const measure =
      typeof CanvasRenderingContext2D === 'undefined'
        ? null
        : document.createElement('canvas').getContext('2d');
    if (measure) measure.font = LENS_FONT;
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
        lensNameLength:
          (measure?.measureText(s.name).width ?? 0) > LENS_NAME_LENGTH ? LENS_NAME_LENGTH : null,
      };
    });
  });

  private readonly topPosition = computed(() => this.positionAt(0));
  private readonly hoverPosition = computed(() => {
    const hover = this.hovered();
    return hover ? this.positionAt(hover.angle) : null;
  });
  private readonly topIndex = computed(() => this.indexAt(this.topPosition()));
  private readonly hoverIndex = computed(() => this.indexAt(this.hoverPosition()));
  private readonly lensGeometry = computed(() => lensGeometry(this.slices().length));
  protected readonly topLens = computed(() => this.magnify(this.topIndex(), this.showFixedFocus()));
  protected readonly hoverLens = computed(() => this.magnify(this.hoverIndex()));
  protected readonly topLensPhase = computed(() => this.lensPhase(this.topPosition()));
  protected readonly hoverLensPhase = computed(() => this.lensPhase(this.hoverPosition()));

  protected showHover(event: PointerEvent): void {
    if (event.pointerType === 'touch' || this.slices().length === 0) return;
    const face = event.currentTarget as HTMLElement;
    const bounds = face.getBoundingClientRect();
    const x = event.clientX - bounds.left - bounds.width / 2;
    const y = event.clientY - bounds.top - bounds.height / 2;
    const radius = Math.hypot(x, y);
    if (radius === 0 || radius > bounds.width * 0.49) {
      this.clearHover();
      return;
    }

    if (!this.hovered()) {
      this.hoverPanel()?.nativeElement.showPopover?.();
      document.addEventListener('scroll', this.dismissHover, true);
      window.addEventListener('resize', this.dismissHover);
    }
    this.hovered.set({
      angle: (Math.atan2(x, -y) * 180) / Math.PI,
      x: bounds.left,
      y: bounds.top,
      diameter: bounds.width,
      clipBottom: Math.max(
        0,
        bounds.bottom - (face.parentElement?.getBoundingClientRect().bottom ?? bounds.bottom),
      ),
      labelX: 50 + (23 * x) / radius,
      labelY: 50 + (25 * y) / radius,
    });
  }

  protected clearHover(): void {
    if (!this.hovered()) return;
    this.hovered.set(null);
    this.hoverPanel()?.nativeElement.hidePopover?.();
    document.removeEventListener('scroll', this.dismissHover, true);
    window.removeEventListener('resize', this.dismissHover);
  }

  protected lensLabelTransform(wedge: LensWedgeShape, lensAngle: number, phase: number): string {
    let angle = wedge.angle;
    let point = wedge.labelPoint;
    const geometry = this.lensGeometry();
    if (geometry && wedge.labelRange) {
      // The end slots can change width as they scroll. Center their labels in the visible part.
      const start = Math.max(geometry.firstAngle, wedge.labelRange.start + phase);
      const end = Math.min(geometry.lastAngle, wedge.labelRange.end + phase);
      angle = (start + end) / 2 - phase;
      point = lensPoint(angle, (LENS_OUTER_RADIUS + LENS_INNER_RADIUS) / 2);
    }
    const flip = Math.sin(((angle + lensAngle + phase) * Math.PI) / 180) < -0.00001;
    return `translate(${point}) rotate(${angle - 90 + (flip ? 180 : 0)})`;
  }

  private positionAt(angle: number): number | null {
    const count = this.slices().length;
    return count ? slicePosition(this.displayedRotation(), count, angle) : null;
  }

  private indexAt(position: number | null): number | null {
    return position === null ? null : Math.floor(position) % this.slices().length;
  }

  private lensPhase(position: number | null): number {
    const geometry = this.lensGeometry();
    if (position === null || !geometry) return 0;
    // Apply the exact fraction of wheel rotation at the wider angle of a magnified wedge.
    return (0.5 - (position % 1)) * geometry.step;
  }

  private magnify(index: number | null, includeNearby = false) {
    const geometry = this.lensGeometry();
    if (index === null || !geometry) return null;
    const paths = this.paths();
    const slices = this.slices();
    const shapes = geometry.wedges;
    const center = geometry.center;
    const shown = new Set<number>();
    const wedges = shapes.map((shape, offset) => {
      const i = (index + offset - center + paths.length) % paths.length;
      if (includeNearby && !shape.buffer) shown.add(slices[i].participantId);
      const { name, color, lensNameLength } = paths[i];
      return { ...shape, name, color, lensNameLength };
    });
    // Keep names missed by the crop available in the badge's tooltip.
    const extraNames =
      includeNearby && shown.size < Math.min(paths.length, NEARBY_NAMES + 1)
        ? nearbyParticipantIndices(slices, index, NEARBY_NAMES)
            .filter((i) => !shown.has(slices[i].participantId))
            .map((i) => paths[i].name)
        : [];
    const focus = paths[index];
    return {
      focus,
      focusTitle: extraNames.length
        ? [focus.name, 'Other nearby participants', ...extraNames].join('\n')
        : focus.name,
      focusPath: shapes[center].path,
      frame: geometry.frame,
      edges: geometry.edges,
      sides: geometry.sides,
      wedges,
    };
  }

  /**
   * Spins to one slice of this person (picked at random when they have several) for `duration` milliseconds.
   * The magnifier follows the same eased progress as the disc, including as it slows down.
   */
  spinTo(participantId: number, duration = 5000): Promise<void> {
    const slices = this.slices();
    const own = slices
      .map((s, i) => (s.participantId === participantId ? i : -1))
      .filter((i) => i >= 0);
    if (!own.length) return Promise.resolve();
    const index = own[Math.floor(Math.random() * own.length)];
    this.finish?.();

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Both modes make multiple full turns. Reduced motion uses a lower rotation speed.
    const turns = reducedMotion
      ? Math.max(2, Math.round(duration / 2200))
      : Math.max(3, Math.round(duration / 900));
    const start = this.displayedRotation();
    const end = rotationFor(start, index, slices.length, turns, Math.random());

    if (duration <= 0) {
      this.displayedRotation.set(end);
      this.showFixedFocus.set(true);
      this.clearHover();
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let firstFrame: number | undefined;
      let frame: number;
      const complete = () => {
        this.finish = null;
        cancelAnimationFrame(frame);
        this.spinning.set(false);
        this.displayedRotation.set(end);
        this.showFixedFocus.set(true);
        this.clearHover();
        resolve();
      };
      const update = (now: number) => {
        firstFrame ??= now;
        const progress = (now - firstFrame) / duration;
        if (progress >= 1) {
          complete();
          return;
        }

        this.displayedRotation.set(start + (end - start) * spinProgress(progress));
        this.showFixedFocus.set(progress >= FAST_SPIN_FRACTION);
        frame = requestAnimationFrame(update);
      };
      this.showFixedFocus.set(false);
      this.spinning.set(true);
      this.finish = complete;
      frame = requestAnimationFrame(update);
    });
  }

  ngOnDestroy(): void {
    this.finish?.();
    this.clearHover();
  }
}

// Fan out the neighboring tickets so their names fit, keeping the inner edge on the wheel rim.
function lensGeometry(count: number) {
  if (count === 0) return null;
  const available = Math.min(count, NEARBY_NAMES + 1);
  const neighbors = Math.floor((available - 1) / 2);
  const visible = 1 + 2 * neighbors;
  const sweep = Math.min(100, 16 * available);
  const step = sweep / visible;
  const firstAngle = -sweep / 2;
  const lastAngle = sweep / 2;
  const outer = LENS_OUTER_RADIUS;
  const inner = LENS_INNER_RADIUS;
  const band = (from: number, to: number) =>
    `M${lensPoint(from, outer)} A${outer} ${outer} 0 0 1 ${lensPoint(to, outer)} ` +
    `L${lensPoint(to, inner)} A${inner} ${inner} 0 0 0 ${lensPoint(from, inner)} Z`;
  const indicator = (radius: number) => {
    const start = lensPoint(firstAngle, radius);
    const end = lensPoint(lastAngle, radius);
    return { path: `M${start} A${radius} ${radius} 0 0 1 ${end}`, ends: [start, end] };
  };
  // On small draws, extend the end slots behind the clip instead of showing an extra slot.
  const buffers = count > NEARBY_NAMES + 1 ? 1 : 0;
  const center = neighbors + buffers;
  const wedges = Array.from({ length: visible + 2 * buffers }, (_, offset): LensWedgeShape => {
    const mid = (offset - center) * step;
    const first = !buffers && offset === 0;
    const last = !buffers && offset === visible - 1;
    const start = mid - step / 2 - (first ? step / 2 : 0);
    const end = mid + step / 2 + (last ? step / 2 : 0);
    return {
      path: band(start, end),
      labelPoint: lensPoint(mid, (outer + inner) / 2),
      angle: mid,
      buffer: offset < buffers || offset >= visible + buffers,
      labelRange: first || last ? { start, end } : undefined,
    };
  });
  return {
    frame: band(firstAngle, lastAngle),
    // Keep both indicators outside the ticket bands, even when the lenses fully overlap.
    edges: { fixed: indicator(outer + 4), hover: indicator(inner - 4) },
    sides: [firstAngle, lastAngle]
      .map((angle) => `M${lensPoint(angle, inner)} L${lensPoint(angle, outer)}`)
      .join(' '),
    firstAngle,
    lastAngle,
    center,
    step,
    wedges,
  };
}

function lensPoint(angle: number, distance: number): string {
  const radians = (angle * Math.PI) / 180;
  return `${100 + distance * Math.sin(radians)} ${100 - distance * Math.cos(radians)}`;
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
