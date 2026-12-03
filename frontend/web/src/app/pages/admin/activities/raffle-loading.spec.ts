import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, of } from 'rxjs';
import { ApiService } from '../../../core/api.service';
import { Activity, ActivityListItem, ActivityParticipant, RaffleDraw } from '../../../core/models';
import { ActivityParticipantsComponent } from '../../../shared/activity-participants/activity-participants';
import { ActivitiesComponent } from './activities';
import { ActivityBrowserComponent } from './activity-browser';

function raffle(id: number, title: string): Activity {
  return {
    id,
    title,
    kind: 'Raffle',
    status: 'Draft',
    wheelCount: 1,
    maxPicks: 1,
    places: 1,
    createdAt: '2026-12-03T00:00:00Z',
    prizes: [],
  };
}

function participant(name: string): ActivityParticipant {
  return {
    id: 10,
    userId: null,
    name,
    email: 'entrant@example.com',
    gender: null,
    hasPhoto: true,
    external: true,
    inviteStatus: 'Pending',
    sentAt: null,
    submittedAt: null,
    entries: 3,
    hasWon: false,
  };
}

function reply<T>(request: Subject<T>, data: T): void {
  request.next(data);
  request.complete();
}

describe('Raffle editor loading', () => {
  const first = raffle(1, 'First raffle');
  const second = raffle(2, 'Second raffle');

  function render(api: Partial<ApiService>) {
    const items: ActivityListItem[] = [first, second].map((activity) => ({
      ...activity,
      participantCount: 1,
    }));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiService,
          useValue: {
            activities: () => of(items),
            listContacts: () => of([]),
            listEvents: () => of([]),
            ...api,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ActivitiesComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const browser = fixture.debugElement.query(By.directive(ActivityBrowserComponent))
      .componentInstance as ActivityBrowserComponent;
    const pick = (id: number) => {
      root.querySelectorAll<HTMLButtonElement>('.ab-row-main')[id - 1].click();
      fixture.detectChanges();
    };
    return { fixture, root, browser, pick };
  }

  it('keeps the latest selection through preparation and loads its photos after the editor', async () => {
    const firstDetails = new Subject<Activity>();
    const secondDetails = new Subject<Activity>();
    const latestDetails = new Subject<Activity>();
    const firstRoster = new Subject<ActivityParticipant[]>();
    const latestRoster = new Subject<ActivityParticipant[]>();
    const latestDraws = new Subject<RaffleDraw[]>();
    const photoResponse = new Subject<Record<number, string>>();
    const activity = vi.fn((id: number) => (id === 1 ? latestDetails : secondDetails));
    activity.mockReturnValueOnce(firstDetails);
    const activityParticipants = vi.fn(() => latestRoster);
    activityParticipants.mockReturnValueOnce(firstRoster);
    const activityPhotos = vi.fn(() => photoResponse);
    const raffleDraws = vi.fn(() => latestDraws);
    const { fixture, root, browser, pick } = render({
      activity,
      activityParticipants,
      activityPhotos,
      raffleDraws,
    });

    pick(1);
    pick(2);
    pick(1);
    expect(firstDetails.observed).toBe(false);
    expect(firstRoster.observed).toBe(false);
    expect(secondDetails.observed).toBe(false);
    expect(activity.mock.calls).toEqual([[1], [2], [1]]);
    expect(root.querySelector('.ab-row.active strong')?.textContent).toBe(first.title);
    expect(root.querySelector('.ab-state')?.textContent).toContain('Loading raffle');
    expect(root.querySelector('.ab-row.active [aria-busy="true"] mat-spinner')).toBeTruthy();
    expect(root.querySelector('.ab-row:not(.active) [aria-busy="true"]')).toBeNull();

    reply(firstDetails, { ...first, title: 'Stale raffle' });
    reply(secondDetails, second);
    reply(firstRoster, [participant('Stale person')]);
    reply(latestDetails, first);
    reply(latestRoster, [participant('Latest Person')]);
    expect(browser.editorData()).toBeNull();
    expect(activityPhotos).not.toHaveBeenCalled();

    reply(latestDraws, []);
    expect(browser.editorData()?.participants[0].name).toBe('Latest Person');
    expect(browser.editorLoading()).toBe(true);
    fixture.detectChanges();
    expect(root.querySelector('.ab-row.active [aria-busy="true"] mat-spinner')).toBeTruthy();
    await vi.waitFor(() => expect(browser.editorLoading()).toBe(false));
    await fixture.whenStable();

    expect(root.querySelector('.ab-state')).toBeNull();
    expect(root.querySelector('.ab-row.active [aria-busy="true"]')).toBeNull();
    expect(root.querySelector('.ap-row .av-initials')?.textContent).toBe('LP');
    expect(root.querySelector<HTMLInputElement>('.ab-title input')?.value).toBe(first.title);
    expect(
      root.querySelector<HTMLButtonElement>('button[aria-label^="One entry more"]')?.disabled,
    ).toBe(false);
    expect(root.querySelectorAll('.rw-slice')).toHaveLength(3);
    expect(activityParticipants.mock.calls).toHaveLength(3);
    await vi.waitFor(() =>
      expect(activityPhotos).toHaveBeenCalledExactlyOnceWith(1, { quiet: true }),
    );
    expect(photoResponse.observed).toBe(true);

    activity.mockReturnValueOnce(new Subject<Activity>());
    activityParticipants.mockReturnValueOnce(new Subject<ActivityParticipant[]>());
    raffleDraws.mockReturnValueOnce(new Subject<RaffleDraw[]>());
    pick(2);
    expect(photoResponse.observed).toBe(false);
    expect(root.querySelector('.ab-state')?.textContent).toContain('Loading raffle');
    reply(photoResponse, { 10: 'data:image/png;base64,AA==' });
    expect(root.querySelector('.av-img')).toBeNull();
  });

  it('replaces pending photo work when an import refreshes the same raffle', async () => {
    const stalePhotos = new Subject<Record<number, string>>();
    const currentPhotos = new Subject<Record<number, string>>();
    const failedPhotos = new Subject<Record<number, string>>();
    const activityPhotos = vi
      .fn(() => failedPhotos)
      .mockReturnValueOnce(stalePhotos)
      .mockReturnValueOnce(currentPhotos);
    const activityParticipants = vi
      .fn(() => of([participant('Updated Entrant')]))
      .mockReturnValueOnce(of([participant('Original Entrant')]));
    const { fixture, root, pick } = render({
      activity: () => of(first),
      activityPhotos,
      activityParticipants,
      raffleDraws: () => of([]),
      addActivityParticipants: () => of({ added: 1, skipped: 0, notFound: [] }),
    });

    pick(1);
    await fixture.whenStable();
    await vi.waitFor(() => expect(stalePhotos.observed).toBe(true));
    const roster = fixture.debugElement.query(By.directive(ActivityParticipantsComponent))
      .componentInstance as ActivityParticipantsComponent;
    const importParticipant = () => {
      roster.emailText.set('entrant@example.com');
      roster.addEmails();
      fixture.detectChanges();
    };

    importParticipant();
    expect(stalePhotos.observed).toBe(false);
    reply(stalePhotos, { 10: 'data:image/png;base64,AA==' });
    expect(root.querySelector('.ap-name')?.textContent).toContain('Updated Entrant');
    expect(root.querySelector('.av-img')).toBeNull();
    await vi.waitFor(() => expect(currentPhotos.observed).toBe(true));
    const updated = 'data:image/png;base64,Ag==';
    reply(currentPhotos, { 10: updated });
    fixture.detectChanges();
    expect(root.querySelector('.ap-row .av-img')?.getAttribute('src')).toBe(updated);

    importParticipant();
    await vi.waitFor(() => expect(failedPhotos.observed).toBe(true));
    failedPhotos.error(new Error('Photo refresh failed'));
    fixture.detectChanges();
    expect(root.querySelector('.ab-state')).toBeNull();
    expect(root.querySelector('.ap-row .av-img')?.getAttribute('src')).toBe(updated);
  });

  it('offers retry for a failed initial load and opens an empty raffle without requesting photos', async () => {
    const firstAttempt = new Subject<Activity>();
    const activity = vi.fn((): Observable<Activity> => of(first)).mockReturnValueOnce(firstAttempt);
    const activityPhotos = vi.fn(() => of({}));
    const { fixture, root, browser, pick } = render({
      activity,
      activityPhotos,
      activityParticipants: () => of([]),
      raffleDraws: () => of([]),
    });

    pick(1);
    firstAttempt.error(new Error('Details unavailable'));
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not load this raffle',
    );
    root.querySelector<HTMLButtonElement>('.ab-state button')!.click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(browser.editorLoading()).toBe(false));
    await fixture.whenStable();

    expect(root.querySelector('.ab-state')).toBeNull();
    expect(root.querySelector('.ap-empty')?.textContent).toContain('No one yet');
    expect(activityPhotos).not.toHaveBeenCalled();
  });
});
