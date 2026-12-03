import { TestBed } from '@angular/core/testing';
import { RaffleWheelComponent } from './raffle-wheel';
import { FAST_SPIN_FRACTION, buildSlices, sliceAt, slicePosition } from './wheel-math';

describe('RaffleWheelComponent', () => {
  it('shows a name label on every slice of a 100-entry wheel', () => {
    const slices = Array.from({ length: 100 }, (_, index) => ({
      participantId: index + 1,
      name: `Guest ${index + 1}`,
    }));
    const fixture = TestBed.createComponent(RaffleWheelComponent);
    fixture.componentRef.setInput('slices', slices);
    fixture.detectChanges();

    const wheel = fixture.nativeElement as HTMLElement;
    const labels = Array.from(wheel.querySelectorAll('.rw-svg text'), (label) =>
      label.textContent.trim(),
    );
    expect(labels).toEqual([...slices.slice(0, 99).map((slice) => slice.name), 'Guest 1…']);
    expect(wheel.querySelector('path:last-of-type title')?.textContent).toBe('Guest 100');
  });

  it.each([
    { reducedMotion: false, selectedMs: undefined, duration: 5000 },
    { reducedMotion: true, selectedMs: undefined, duration: 5000 },
    { reducedMotion: true, selectedMs: 2000, duration: 2000 },
  ])(
    'animates and magnifies a 500-entry spin for $duration ms with reduced motion = $reducedMotion',
    async ({ reducedMotion, selectedMs, duration }) => {
      const slices = Array.from({ length: 500 }, (_, index) => ({
        participantId: index + 1,
        name: `Raffle Participant ${index + 1}`,
      }));
      const fixture = TestBed.createComponent(RaffleWheelComponent);
      fixture.componentRef.setInput('slices', slices);
      fixture.detectChanges();

      const wheel = fixture.nativeElement as HTMLElement;
      const magnifiedName = () =>
        wheel.querySelector('.rw-top-lens .rw-lens-name')?.textContent?.trim();
      const badge = wheel.querySelector('.rw-top-lens .rw-lens-focus')!;
      const badgeHidden = () => badge.classList.contains('rw-lens-focus-hidden');
      expect(wheel.querySelectorAll('.rw-slice')).toHaveLength(500);
      expect(magnifiedName()).toBe(slices[0].name);
      expect(badgeHidden()).toBe(false);
      expect(badge.querySelector('.rw-lens-label')).toBeNull();
      const names = [
        ...wheel.querySelectorAll('.rw-top-lens .rw-lens-wedge-name:not([aria-hidden])'),
      ].map((text) => text.textContent.trim());
      expect(names).toEqual(
        [...slices.slice(-15), ...slices.slice(0, 16)].map((slice) => slice.name),
      );
      const lensWedges = [
        ...wheel.querySelectorAll('.rw-top-lens .rw-lens-wedge:not([aria-hidden])'),
      ];
      expect(lensWedges).toHaveLength(31);
      expect(wheel.querySelectorAll('.rw-top-lens .rw-lens-wedge[aria-hidden]')).toHaveLength(2);
      const rim = wheel.querySelector('.rw-top-lens .rw-lens-rim');
      expect(rim?.getAttribute('d')?.match(/ A/g)).toHaveLength(2);
      expect(rim?.getAttribute('d')).toContain('A98 98 0 0 0');
      for (const wedge of [lensWedges[0], lensWedges.at(-1)]) {
        expect(wedge?.getAttribute('d')?.match(/ A/g)).toHaveLength(2);
      }
      const mainColors = [...wheel.querySelectorAll('.rw-slice')].map((path) =>
        path.getAttribute('fill'),
      );
      const lensColors = lensWedges.map((path) => path.getAttribute('fill'));
      expect(lensColors).toEqual([...mainColors.slice(-15), ...mainColors.slice(0, 16)]);

      const rotor = wheel.querySelector<HTMLElement>('.rw-rotor')!;
      const rotation = () => Number(rotor.style.transform.match(/rotate\(([-.\d]+)deg\)/)?.[1]);
      const phase = () =>
        Number(wheel.querySelector('.rw-lens-motion')?.getAttribute('transform')?.split(/[ (]/)[1]);
      vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
      vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
      try {
        const winnerIndex = 418;
        const spin = fixture.componentInstance.spinTo(
          slices[winnerIndex].participantId,
          selectedMs,
        );
        fixture.detectChanges();
        expect(badgeHidden()).toBe(true);
        let stopped = false;
        void spin.then(() => (stopped = true));
        await vi.advanceTimersByTimeAsync(160);
        fixture.detectChanges();
        const firstAngle = rotation();
        expect(firstAngle).not.toBe(0);
        expect(stopped).toBe(false);
        expect(magnifiedName()).toBe(slices[sliceAt(firstAngle, slices.length)].name);
        const firstPhase = phase();
        expect(firstPhase).toBeCloseTo((0.5 - (slicePosition(firstAngle, 500) % 1)) * (100 / 31));

        await vi.advanceTimersByTimeAsync(160);
        fixture.detectChanges();
        expect(rotation()).not.toBe(firstAngle);
        expect(stopped).toBe(false);
        expect(magnifiedName()).toBe(slices[sliceAt(rotation(), slices.length)].name);
        expect(phase()).not.toBe(firstPhase);
        expect(phase()).toBeCloseTo((0.5 - (slicePosition(rotation(), 500) % 1)) * (100 / 31));

        const slowdownAt = duration * FAST_SPIN_FRACTION;
        await vi.advanceTimersByTimeAsync(slowdownAt - 321);
        fixture.detectChanges();
        expect(badgeHidden()).toBe(true);
        await vi.advanceTimersByTimeAsync(41);
        fixture.detectChanges();
        expect(badgeHidden()).toBe(false);
        expect(stopped).toBe(false);

        await vi.advanceTimersByTimeAsync(duration - slowdownAt - 41);
        expect(stopped).toBe(false);
        await vi.advanceTimersByTimeAsync(41);
        await spin;
        fixture.detectChanges();
        expect(magnifiedName()).toBe(slices[winnerIndex].name);
        expect(badgeHidden()).toBe(false);
        if (reducedMotion) {
          expect(rotation()).toBeGreaterThanOrEqual(720);
          expect(rotation()).toBeLessThan(1080);
        } else {
          expect(rotation()).toBeGreaterThan(2160);
        }
      } finally {
        random.mockRestore();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    },
  );

  it.each([2, 4, 5, 30])(
    'shows equal slot counts around the focus on a %s-entry wheel',
    async (count) => {
      const slices = Array.from({ length: count }, (_, index) => ({
        participantId: index + 1,
        name: `Guest ${index + 1}`,
      }));
      const fixture = TestBed.createComponent(RaffleWheelComponent);
      fixture.componentRef.setInput('slices', slices);
      fixture.detectChanges();
      await fixture.componentInstance.spinTo(2, 0);
      fixture.detectChanges();

      const wheel = fixture.nativeElement as HTMLElement;
      const checkWindow = (selector: string) => {
        const lens = wheel.querySelector(selector)!;
        const focus = lens.querySelector('.rw-lens-name')?.textContent.trim();
        const names = [...lens.querySelectorAll('.rw-lens-wedge-name')].map((label) =>
          label.textContent.trim(),
        );
        const neighbors = Math.floor((count - 1) / 2);
        const focusIndex = slices.findIndex((slice) => slice.name === focus);
        expect(focusIndex).toBeGreaterThanOrEqual(0);
        expect(names).toEqual(
          Array.from(
            { length: 1 + 2 * neighbors },
            (_, i) => slices[(focusIndex + i - neighbors + count) % count].name,
          ),
        );
      };
      checkWindow('.rw-top-lens');

      const face = wheel.querySelector('.rw-face')!;
      vi.spyOn(face, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 200, 200));
      face.dispatchEvent(new MouseEvent('pointermove', { clientX: 190, clientY: 130 }));
      fixture.detectChanges();
      checkWindow('.rw-hover');
    },
  );

  it('opens an independent magnifier for the hovered angle and closes it on pointer leave', () => {
    const slices = Array.from({ length: 500 }, (_, index) => ({
      participantId: index + 1,
      name: `Guest ${index + 1}`,
    }));
    const fixture = TestBed.createComponent(RaffleWheelComponent);
    fixture.componentRef.setInput('slices', slices);
    fixture.detectChanges();

    const wheel = fixture.nativeElement as HTMLElement;
    const face = wheel.querySelector('.rw-face')!;
    vi.spyOn(face, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 200, 200));
    face.dispatchEvent(new MouseEvent('pointermove', { clientX: 190, clientY: 130 }));
    fixture.detectChanges();
    expect(wheel.querySelector('.rw-top-lens .rw-lens-name')?.textContent.trim()).toBe('Guest 1');
    expect(wheel.querySelector('.rw-hover .rw-lens-name')?.textContent.trim()).toBe('Guest 126');
    expect(wheel.querySelector('.rw-hover .rw-lens-focus-hidden')).toBeNull();
    expect(wheel.querySelector('.rw-top-lens .rw-lens-pointer')).not.toBeNull();
    expect(wheel.querySelector('.rw-hover .rw-lens-pointer-hover')).not.toBeNull();
    expect(wheel.querySelectorAll('.rw-hover .rw-lens-wedge-name:not([aria-hidden])')).toHaveLength(
      31,
    );
    const topClip = wheel.querySelector('.rw-top-lens clipPath')?.id;
    const hoverClip = wheel.querySelector('.rw-hover clipPath')?.id;
    expect(topClip).toBeTruthy();
    expect(hoverClip).toBeTruthy();
    expect(topClip).not.toBe(hoverClip);
    expect(wheel.querySelector('.rw-hover .rw-lens-wheel g')?.getAttribute('transform')).toBe(
      'rotate(90 100 100)',
    );

    face.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 200 }));
    fixture.detectChanges();
    expect(wheel.querySelector('.rw-hover .rw-lens-wheel g')?.getAttribute('transform')).toBe(
      'rotate(180 100 100)',
    );

    // Both edges remain beyond the colored wedges when the two arcs share the same angle.
    face.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 60 }));
    fixture.detectChanges();
    expect(wheel.querySelector('.rw-hover .rw-lens-wheel g')?.getAttribute('transform')).toBe(
      'rotate(0 100 100)',
    );
    expect(wheel.querySelector('.rw-top-lens .rw-lens-edge')?.getAttribute('d')).toContain(
      'A149 149',
    );
    expect(wheel.querySelector('.rw-hover .rw-lens-edge-dashed')?.getAttribute('d')).toContain(
      'A94 94',
    );
    expect(wheel.querySelectorAll('.rw-top-lens circle.rw-lens-edge-marker')).toHaveLength(2);
    expect(wheel.querySelectorAll('.rw-hover path.rw-lens-edge-marker')).toHaveLength(2);
    expect(
      wheel.querySelector('.rw-hover .rw-lens-side')?.getAttribute('d')?.match(/M/g),
    ).toHaveLength(2);

    face.dispatchEvent(new MouseEvent('pointermove', { clientX: 28, clientY: 38 }));
    fixture.detectChanges();
    expect(wheel.querySelector('.rw-hover .rw-lens-name')).toBeNull();

    face.dispatchEvent(new MouseEvent('pointermove', { clientX: 190, clientY: 130 }));
    face.dispatchEvent(new MouseEvent('pointerleave'));
    fixture.detectChanges();
    expect(wheel.querySelector('.rw-hover .rw-lens-name')).toBeNull();
  });

  it('keeps other nearby people in the badge tooltip when repeat tickets fill the magnifier', async () => {
    const people = Array.from({ length: 31 }, (_, index) => ({
      id: index + 1,
      name: `Guest ${index + 1}`,
      entries: index === 0 ? 470 : 1,
    }));
    const fixture = TestBed.createComponent(RaffleWheelComponent);
    fixture.componentRef.setInput('slices', buildSlices(people));
    fixture.detectChanges();
    await fixture.componentInstance.spinTo(people[0].id, 0);
    fixture.detectChanges();

    const lens = (fixture.nativeElement as HTMLElement).querySelector('.rw-top-lens')!;
    const drawn = [...lens.querySelectorAll('.rw-lens-wedge-name:not([aria-hidden])')].map((text) =>
      text.textContent.trim(),
    );
    const extra = lens.querySelector('.rw-lens-name')!.getAttribute('title')!.split('\n').slice(2);
    expect(lens.querySelector('ul')).toBeNull();
    expect(drawn).toHaveLength(31);
    expect(drawn.filter((name) => name === 'Guest 1').length).toBeGreaterThan(1);
    expect(new Set([...drawn, ...extra])).toEqual(new Set(people.map((person) => person.name)));
  });
});
