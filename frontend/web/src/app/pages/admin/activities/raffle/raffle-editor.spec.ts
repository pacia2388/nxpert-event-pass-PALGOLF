import { TestBed } from '@angular/core/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSelectHarness } from '@angular/material/select/testing';
import { of, Subject } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import { Activity, ActivityParticipant, RafflePrize } from '../../../../core/models';
import { RaffleEditorComponent } from './raffle-editor';

describe('Raffle prize quantity', () => {
  for (const succeeds of [true, false]) {
    it(`shows only the saved quantity when the update ${succeeds ? 'succeeds' : 'fails'}`, () => {
      const prize = { id: 2, name: 'Umbrella', quantity: 3, awarded: 0 };
      const response = new Subject<RafflePrize>();
      const updateRafflePrize = vi.fn(() => response);
      TestBed.configureTestingModule({
        providers: [
          {
            provide: ApiService,
            useValue: {
              raffleDraws: () => of([]),
              activityParticipants: () => of([]),
              listContacts: () => of([]),
              listEvents: () => of([]),
              updateRafflePrize,
            },
          },
        ],
      });
      const activity: Activity = {
        id: 1,
        kind: 'Raffle',
        title: 'Test raffle',
        status: 'Draft',
        wheelCount: 1,
        maxPicks: 1,
        places: 1,
        createdAt: '',
        prizes: [prize],
      };
      const fixture = TestBed.createComponent(RaffleEditorComponent);
      fixture.componentRef.setInput('activity', activity);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      const quantity = root.querySelector<HTMLInputElement>('.re-prize input')!;
      quantity.value = '5';
      quantity.dispatchEvent(new Event('change'));
      fixture.detectChanges();

      expect(updateRafflePrize).toHaveBeenCalledWith(activity.id, prize.id, prize.name, 5);
      expect(quantity.value).toBe('3');
      expect(quantity.disabled).toBe(true);
      expect(root.querySelector('mat-hint')?.textContent).toContain('Saving');
      if (succeeds) {
        response.next({ ...prize, quantity: 5 });
        response.complete();
      } else {
        response.error(new Error('Save failed'));
      }
      fixture.detectChanges();

      expect(quantity.value).toBe(succeeds ? '5' : '3');
      expect(quantity.disabled).toBe(false);
    });
  }
});

describe('Raffle prize ordering and participant search', () => {
  const activity: Activity = {
    id: 1,
    kind: 'Raffle',
    title: 'Test raffle',
    status: 'Draft',
    wheelCount: 1,
    maxPicks: 1,
    places: 1,
    createdAt: '',
    prizes: [
      { id: 2, name: 'Umbrella', quantity: 3, awarded: 1 },
      { id: 3, name: 'Towel', quantity: 2, awarded: 0 },
    ],
  };

  function render(api: Partial<ApiService>) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiService,
          useValue: {
            raffleDraws: () => of([]),
            activityParticipants: () => of([]),
            listContacts: () => of([]),
            listEvents: () => of([]),
            ...api,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(RaffleEditorComponent);
    fixture.componentRef.setInput('activity', activity);
    fixture.detectChanges();
    return fixture;
  }

  it('moves an awarded prize down and uses the saved order', () => {
    const response = new Subject<Activity>();
    const reorderRafflePrizes = vi.fn(() => response);
    const fixture = render({ reorderRafflePrizes });
    const root = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const names = () =>
      Array.from(root.querySelectorAll('.re-prize-name'), (name) => name.textContent.trim());

    expect(button('Move Umbrella up').disabled).toBe(true);
    expect(button('Move Towel down').disabled).toBe(true);
    expect(button('Delete Umbrella').disabled).toBe(true);
    button('Move Umbrella down').click();
    fixture.detectChanges();
    expect(reorderRafflePrizes).toHaveBeenCalledWith(1, [3, 2]);
    expect(names()).toEqual(['Umbrella', 'Towel']);
    expect(button('Move Umbrella down').disabled).toBe(true);

    response.next({ ...activity, prizes: [...activity.prizes].reverse() });
    response.complete();
    fixture.detectChanges();
    expect(names()).toEqual(['Towel', 'Umbrella']);
    expect(button('Move Umbrella up').disabled).toBe(false);
  });

  it('switches between raffle add forms and copies participants from a nomination', async () => {
    const activities = vi.fn(() =>
      of([
        {
          id: 8,
          title: 'Nomination source',
          kind: 'Nomination' as const,
          status: 'Open' as const,
          participantCount: 2,
          createdAt: '',
        },
      ]),
    );
    const copyActivityParticipants = vi.fn(() => of({ added: 2, skipped: 0, notFound: [] }));
    const fixture = render({ activities, copyActivityParticipants });
    const root = fixture.nativeElement as HTMLElement;
    const toolbar = root.querySelector('.ap-toolbar')!;
    const tabs = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual([
      'Email',
      'Event attendees',
      'From nomination',
    ]);
    expect(toolbar.querySelector('input[type="search"]')).toBeTruthy();

    const visible = (selector: string) => {
      const field = root.querySelector(selector);
      return !!field && !field.closest('[hidden]');
    };
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(visible('.ap-emails')).toBe(true);
    expect(visible('.ap-guest')).toBe(true);
    expect(visible('.ap-events')).toBe(false);

    tabs[1].click();
    fixture.detectChanges();
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(visible('.ap-events')).toBe(true);
    expect(visible('.ap-guest')).toBe(false);

    tabs[2].click();
    fixture.detectChanges();
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    expect(visible('.ap-copy')).toBe(true);
    expect(visible('.ap-events')).toBe(false);
    const loader = TestbedHarnessEnvironment.loader(fixture);
    const select = await loader.getHarness(MatSelectHarness.with({ ancestor: '.ap-copy' }));
    await select.open();
    const [source] = await select.getOptions({ text: /^Nomination source/ });
    expect(activities).toHaveBeenCalledExactlyOnceWith('Nomination');
    await source.click();
    expect(copyActivityParticipants).toHaveBeenCalledWith(1, 8);
  });

  it('filters the list by name or email and updates the matching participant', async () => {
    const participants: ActivityParticipant[] = [
      { id: 1, name: 'Ana Cruz', email: 'ana@example.com', entries: 1 },
      { id: 2, name: 'Ben Reyes', email: 'golfer@example.com', entries: 2 },
    ].map((p) => ({
      ...p,
      userId: null,
      gender: null,
      hasPhoto: false,
      external: true,
      inviteStatus: 'Pending',
      sentAt: null,
      submittedAt: null,
      hasWon: false,
    }));
    const setParticipantEntries = vi.fn(() => of(undefined));
    const fixture = render({
      activity: () => of(activity),
      activityParticipants: () => of(participants.map((participant) => ({ ...participant }))),
      setParticipantEntries,
    });
    await fixture.whenStable();
    const initialSlices = fixture.componentInstance.slices();
    fixture.componentInstance.reload();
    await fixture.whenStable();
    expect(fixture.componentInstance.slices()).toBe(initialSlices);

    const root = fixture.nativeElement as HTMLElement;
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;

    const find = (value: string) => {
      search.value = value;
      search.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    find(' ANA ');
    expect(root.querySelectorAll('.ap-row')).toHaveLength(1);
    expect(root.querySelector('.ap-name')?.textContent).toContain('Ana Cruz');
    find('GOLFER@');
    expect(root.querySelectorAll('.ap-row')).toHaveLength(1);
    expect(root.querySelector('.ap-name')?.textContent).toContain('Ben Reyes');
    root
      .querySelector<HTMLButtonElement>('button[aria-label="One entry more for Ben Reyes"]')!
      .click();
    fixture.detectChanges();
    expect(setParticipantEntries).toHaveBeenCalledWith(1, 2, 3);
    expect(root.querySelector('.ap-entry-count')?.textContent).toBe('3');
    expect(root.querySelectorAll('.rw-slice')).toHaveLength(4);

    find('missing');
    expect(root.querySelector('.ap-empty')?.textContent).toContain('No participants match');
    find('');
    expect(root.querySelectorAll('.ap-row')).toHaveLength(2);
  });
});
