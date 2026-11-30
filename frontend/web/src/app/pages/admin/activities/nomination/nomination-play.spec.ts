import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { EMPTY, of } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import { Activity, NominationResultPlace } from '../../../../core/models';
import { RealtimeService } from '../../../../core/realtime.service';
import { NominationPlayComponent } from './nomination-play';

describe('Nomination Play reveal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function render(places: number[]) {
    const activity: Activity = {
      id: 1,
      kind: 'Nomination',
      title: 'Best golfer',
      status: 'Closed',
      wheelCount: 1,
      maxPicks: 1,
      places: Math.max(...places),
      createdAt: '',
      prizes: [],
    };
    const results: NominationResultPlace[] = places.map((place, index) => ({
      place,
      participantId: index + 1,
      name: `Winner ${index + 1}`,
      gender: null,
      photoUrl: null,
      votes: 5 - place,
    }));
    const nominationResults = vi.fn(() => of(results));
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { activityId: activity.id } },
        { provide: RealtimeService, useValue: { nominationChanged$: EMPTY } },
        {
          provide: ApiService,
          useValue: {
            activity: () => of(activity),
            nominationLive: () =>
              of({
                status: activity.status,
                submitted: 3,
                total: 4,
                places: results.map(({ place, gender, votes }, index) => ({
                  place,
                  gender,
                  votes,
                  alias: `Nominee ${index + 1}`,
                })),
              }),
            nominationResults,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(NominationPlayComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return {
      root,
      nominationResults,
      show: root.querySelector<HTMLButtonElement>('button.np-gold')!,
      names: () => Array.from(root.querySelectorAll('.np-name'), (name) => name.textContent.trim()),
      advance: () => {
        vi.advanceTimersByTime(10_000);
        fixture.detectChanges();
      },
    };
  }

  it('requires two clicks for two places, with first place revealed last', () => {
    const { root, nominationResults, show, names, advance } = render([1, 2]);
    expect(names()).toEqual([]);
    expect(root.querySelectorAll('.np-front app-avatar')).toHaveLength(2);
    expect(root.querySelectorAll('.np-back')).toHaveLength(0);
    show.click();
    advance();
    expect(names()).toEqual(['Winner 2']);
    expect(show.disabled).toBe(false);
    expect(root.querySelector('app-fireworks')).toBeNull();

    show.click();
    advance();
    expect(names()).toEqual(['Winner 1', 'Winner 2']);
    expect(show.disabled).toBe(true);
    expect(root.querySelector('app-fireworks')).toBeTruthy();
    expect(nominationResults).toHaveBeenCalledTimes(1);
  });

  it('reveals only the clicked card when two winners share second place', () => {
    const { root, show, names, advance } = render([1, 2, 2]);
    root
      .querySelector<HTMLButtonElement>('button[aria-label="Reveal Nominee 3, 2nd place"]')!
      .click();
    advance();
    expect(names()).toEqual(['Winner 3']);
    expect(show.textContent).toContain('Show 2nd place');
    expect(root.querySelector('button[aria-label="Reveal Nominee 2, 2nd place"]')).toBeTruthy();

    show.click();
    advance();
    expect(names()).toEqual(['Winner 2', 'Winner 3']);
    expect(show.textContent).toContain('Show 1st place');

    show.click();
    advance();
    expect(names()).toEqual(['Winner 1', 'Winner 2', 'Winner 3']);
  });

  it('reveals both tied cards together when the main button is clicked', () => {
    const { show, names, advance } = render([1, 2, 2]);
    show.click();
    advance();
    expect(names()).toEqual(['Winner 2', 'Winner 3']);
    expect(show.textContent).toContain('Show 1st place');
  });
});
