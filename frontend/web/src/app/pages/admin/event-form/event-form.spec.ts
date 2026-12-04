import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { of } from 'rxjs';
import { ApiService } from '../../../core/api.service';
import { CategoryService } from '../../../core/category.service';
import { OfflineBundle } from '../../../core/models';
import { OfflineService } from '../../../core/offline.service';
import { ToastService } from '../../../core/toast.service';
import { EventFormComponent } from './event-form';

const cache = (presentationFiles: string[], presentationImages: (string | null)[]) =>
  ({ presentationFiles, event: { presentationImages } }) as OfflineBundle;

describe('event presentation previews', () => {
  const getBundle = vi.fn();
  const refreshBundle = vi.fn();
  const presentationImage = vi.fn();

  function openEvent(files: string[]) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiService,
          useValue: {
            getEvent: () =>
              of({
                id: 42,
                title: 'Awards',
                startsAt: '2026-12-04T10:00:00',
                endsAt: '2026-12-04T18:00:00',
                presentationFiles: files,
              }),
          },
        },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => '42' } } } },
        { provide: Router, useValue: {} },
        { provide: CategoryService, useValue: {} },
        { provide: ToastService, useValue: {} },
        { provide: OfflineService, useValue: { getBundle, refreshBundle, presentationImage } },
      ],
    }).overrideComponent(EventFormComponent, { set: { template: '', imports: [] } });
    const fixture = TestBed.createComponent(EventFormComponent);
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    getBundle.mockReset();
    refreshBundle.mockReset();
    presentationImage.mockReset();
  });

  it('uses the Face TV bundle for saved slides in the current event order without image requests', async () => {
    getBundle.mockResolvedValue(cache(['first.gif', 'second.png'], ['data:first', 'data:second']));
    const form = openEvent(['second.png', 'first.gif']);

    await vi.waitFor(() =>
      expect(form.presentation().map((slide) => slide.preview)).toEqual([
        'data:second',
        'data:first',
      ]),
    );
    expect(getBundle).toHaveBeenCalledWith(42);
    expect(refreshBundle).not.toHaveBeenCalled();
    expect(presentationImage).not.toHaveBeenCalled();
  });

  it('shows cached slides while new slides are downloaded to the shared bundle', async () => {
    getBundle.mockResolvedValue(cache(['first.gif'], ['data:first']));
    let finishRefresh!: (bundle: OfflineBundle) => void;
    refreshBundle.mockImplementation(() => new Promise((resolve) => (finishRefresh = resolve)));
    const form = openEvent(['new.png', 'first.gif']);

    await vi.waitFor(() => expect(refreshBundle).toHaveBeenCalledWith(42));
    expect(form.presentation().map((slide) => slide.preview)).toEqual([null, 'data:first']);
    form.movePresentation(0, 1);
    finishRefresh(cache(['new.png', 'first.gif'], ['data:new', 'data:first']));

    await vi.waitFor(() =>
      expect(form.presentation().map((slide) => slide.preview)).toEqual(['data:first', 'data:new']),
    );
    expect(presentationImage).not.toHaveBeenCalled();
  });

  it('falls back to one request per missing file when offline storage is unavailable', async () => {
    getBundle.mockRejectedValue(new Error('Storage unavailable'));
    refreshBundle.mockResolvedValue(null);
    presentationImage.mockResolvedValue('data:slide');
    const form = openEvent(['slide.png', 'slide.png']);

    await vi.waitFor(() =>
      expect(form.presentation().map((slide) => slide.preview)).toEqual([
        'data:slide',
        'data:slide',
      ]),
    );
    expect(presentationImage).toHaveBeenCalledExactlyOnceWith('slide.png');
  });
});
