import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { NEVER, Observable, Subject, of } from 'rxjs';
import { ApiService } from '../../../core/api.service';
import {
  Activity,
  ActivityParticipant,
  ActivityStatus,
  NominationLive,
} from '../../../core/models';
import { RealtimeService } from '../../../core/realtime.service';
import { ActivitiesComponent } from './activities';
import { ActivityBrowserComponent } from './activity-browser';

function nomination(id: number, title: string, status: ActivityStatus): Activity {
  return {
    id,
    kind: 'Nomination',
    title,
    status,
    wheelCount: 1,
    maxPicks: 1,
    places: 1,
    createdAt: '2026-12-03T00:00:00Z',
    prizes: [],
  };
}

function guest(name: string, hasPhoto: boolean): ActivityParticipant {
  return {
    id: 10,
    userId: null,
    name,
    email: 'nominee@example.com',
    gender: null,
    hasPhoto,
    external: true,
    inviteStatus: 'Pending',
    sentAt: null,
    submittedAt: null,
    entries: 1,
    hasWon: false,
  };
}

describe('Nomination editor loading', () => {
  const open = nomination(1, 'Open nomination', 'Open');
  const draft = nomination(2, 'Draft nomination', 'Draft');
  const closed = nomination(3, 'Closed nomination', 'Closed');

  function render(api: Partial<ApiService>) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiService,
          useValue: {
            activities: (kind: string) =>
              of(
                kind === 'Nomination'
                  ? [open, draft, closed].map((a) => ({
                      ...a,
                      participantCount: 1,
                    }))
                  : [],
              ),
            activity: (id: number) => of([open, draft, closed][id - 1]),
            listContacts: () => of([]),
            listEvents: () => of([]),
            ...api,
          },
        },
        { provide: RealtimeService, useValue: { nominationChanged$: NEVER } },
      ],
    });
    const fixture = TestBed.createComponent(ActivitiesComponent);
    fixture.componentInstance.tab.set('Nomination');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const browser = fixture.debugElement.query(By.directive(ActivityBrowserComponent))
      .componentInstance as ActivityBrowserComponent;
    const pick = (id: number) => {
      root.querySelectorAll<HTMLButtonElement>('.ab-row-main')[id - 1].click();
      fixture.detectChanges();
    };
    const waitForEditor = async () => {
      await vi.waitFor(() => expect(browser.editorLoading()).toBe(false));
      await fixture.whenStable();
    };
    return { fixture, root, browser, pick, waitForEditor };
  }

  it('waits for the latest board, then loads photos separately and cancels them on switching', async () => {
    const staleBoard = new Subject<NominationLive>();
    const currentBoard = new Subject<NominationLive>();
    const photos = new Subject<Record<number, string>>();
    const nominationLive = vi.fn(() => currentBoard).mockReturnValueOnce(staleBoard);
    const activityPhotos = vi.fn(() => photos);
    const activityParticipants = vi.fn((id: number) =>
      of(id === open.id ? [guest('Active Nominee', true)] : [guest('Draft Nominee', false)]),
    );
    const { fixture, root, browser, pick, waitForEditor } = render({
      nominationLive,
      activityPhotos,
      activityParticipants,
    });

    pick(open.id);
    expect(staleBoard.observed).toBe(true);
    pick(draft.id);
    pick(open.id);
    expect(staleBoard.observed).toBe(false);
    expect(browser.editorData()).toBeNull();
    expect(root.querySelector('.ab-state')?.textContent).toContain('Loading nomination');
    expect(root.querySelector('.ab-row.active [aria-busy="true"] mat-spinner')).toBeTruthy();
    expect(activityPhotos).not.toHaveBeenCalled();

    currentBoard.next({
      status: 'Open',
      submitted: 1,
      total: 1,
      places: [{ place: 1, alias: 'Latest alias', gender: null, votes: 1 }],
    });
    currentBoard.complete();
    fixture.detectChanges();
    expect(browser.editorLoading()).toBe(true);
    await waitForEditor();

    expect(root.querySelector('.ab-state')).toBeNull();
    expect(root.querySelector('.ne-alias')?.textContent).toBe('Latest alias');
    expect(root.querySelector('.ap-row .av-initials')?.textContent).toBe('AN');
    expect(nominationLive.mock.calls).toEqual([[open.id], [open.id]]);
    expect(activityParticipants.mock.calls).toEqual([[open.id], [draft.id], [open.id]]);
    await vi.waitFor(() =>
      expect(activityPhotos).toHaveBeenCalledExactlyOnceWith(open.id, { quiet: true }),
    );
    expect(photos.observed).toBe(true);

    pick(draft.id);
    await waitForEditor();
    expect(photos.observed).toBe(false);
    photos.next({ 10: 'data:image/png;base64,AA==' });
    photos.complete();
    expect(root.querySelector('.ap-name')?.textContent).toContain('Draft Nominee');
    expect(root.querySelector('.ap-row .av-initials')?.textContent).toBe('DN');
    expect(root.querySelector('.ne-alias')).toBeNull();
    expect(activityPhotos).toHaveBeenCalledTimes(1);
  });

  it('retries a failed final board and loads winner details only when requested', async () => {
    const failedBoard = new Subject<NominationLive>();
    const winnerPhoto = 'data:image/png;base64,AQ==';
    const nominationLive = vi
      .fn((): Observable<NominationLive> =>
        of({ status: 'Closed', submitted: 1, total: 1, places: [] }),
      )
      .mockReturnValueOnce(failedBoard);
    const nominationResults = vi.fn(() =>
      of([
        {
          place: 1,
          participantId: 10,
          name: 'Closed Nominee',
          gender: null,
          photoUrl: winnerPhoto,
          votes: 1,
        },
      ]),
    );
    const { fixture, root, pick, waitForEditor } = render({
      nominationLive,
      nominationResults,
      activityParticipants: () => of([guest('Closed Nominee', false)]),
    });

    pick(closed.id);
    failedBoard.error(new Error('Board unavailable'));
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not load this nomination',
    );

    root.querySelector<HTMLButtonElement>('.ab-state button')!.click();
    fixture.detectChanges();
    await waitForEditor();
    expect(root.querySelector('.ne-section-head')?.textContent).toContain('Final board');
    expect(nominationResults).not.toHaveBeenCalled();

    root.querySelector<HTMLButtonElement>('.ne-section-head button')!.click();
    fixture.detectChanges();
    expect(nominationResults).toHaveBeenCalledExactlyOnceWith(closed.id);
    expect(root.querySelector('.ne-winner img')?.getAttribute('src')).toBe(winnerPhoto);

    pick(draft.id);
    await waitForEditor();
    expect(root.querySelector('.ne-winner')).toBeNull();
  });
});
