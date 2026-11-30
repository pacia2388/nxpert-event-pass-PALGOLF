import { TestBed } from '@angular/core/testing';
import { RaffleWheelComponent } from './raffle-wheel';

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
    const labels = Array.from(wheel.querySelectorAll('svg text'), (label) =>
      label.textContent.trim(),
    );
    expect(labels).toEqual([...slices.slice(0, 99).map((slice) => slice.name), 'Guest 1…']);
    expect(wheel.querySelector('path:last-of-type title')?.textContent).toBe('Guest 100');
  });
});
