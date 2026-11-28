import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import { Activity, RafflePrize } from '../../../../core/models';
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
