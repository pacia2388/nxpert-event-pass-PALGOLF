import { AfterViewInit, Component, ElementRef, OnDestroy, viewChild } from '@angular/core';

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
  size: number;
}

const COLORS = ['#ffd25e', '#ff6b6b', '#4dd4ff', '#7cff8a', '#ff8af0', '#ffffff', '#ffa24d'];

/**
 * Fireworks and falling confetti over the whole window while it is shown. Draws on one canvas
 * and stops when removed. Not skipped under "reduce motion": the organizer asked for the show.
 */
@Component({
  selector: 'app-fireworks',
  template: '<canvas #canvas aria-hidden="true"></canvas>',
  styles: `
    :host {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 5;
    }
    canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
  `,
})
export class FireworksComponent implements AfterViewInit, OnDestroy {
  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private frame = 0;
  private sparks: Spark[] = [];
  private nextBurst = 0;

  ngAfterViewInit(): void {
    const el = this.canvas().nativeElement;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const resize = () => {
      el.width = el.clientWidth * devicePixelRatio;
      el.height = el.clientHeight * devicePixelRatio;
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    };
    resize();
    // Confetti from the top edge once, fireworks in bursts.
    const w = () => el.clientWidth;
    const h = () => el.clientHeight;
    for (let i = 0; i < 140; i++)
      this.sparks.push({
        x: Math.random() * w(),
        y: -Math.random() * h() * 0.5,
        vx: (Math.random() - 0.5) * 1.5,
        vy: 1.5 + Math.random() * 2.5,
        life: 260 + Math.random() * 120,
        color: pick(),
        size: 4 + Math.random() * 4,
      });

    const tick = (t: number) => {
      if (t >= this.nextBurst) {
        this.burst(w() * (0.15 + Math.random() * 0.7), h() * (0.12 + Math.random() * 0.4));
        this.nextBurst = t + 350 + Math.random() * 450;
      }
      if (el.width !== el.clientWidth * devicePixelRatio) resize();
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, w(), h());
      ctx.globalCompositeOperation = 'lighter';
      for (const s of this.sparks) {
        s.x += s.vx;
        s.y += s.vy;
        s.vy += s.size > 3.5 ? 0.02 : 0.05; // confetti drifts, sparks fall
        s.vx *= 0.985;
        s.life -= 1;
        ctx.globalAlpha = Math.max(0, Math.min(1, s.life / 40));
        ctx.fillStyle = s.color;
        if (s.size > 3.5) ctx.fillRect(s.x, s.y, s.size, s.size * 0.5);
        else {
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      this.sparks = this.sparks.filter((s) => s.life > 0 && s.y < h() + 20);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.frame);
  }

  private burst(x: number, y: number): void {
    const color = pick();
    const n = 70;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const speed = 2 + Math.random() * 3.5;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        life: 60 + Math.random() * 40,
        color: Math.random() < 0.8 ? color : '#ffffff',
        size: 1.6 + Math.random() * 1.4,
      });
    }
  }
}

function pick(): string {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}
