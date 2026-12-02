import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { FaceDataNotices } from './face-data-notices';
import { compareFaces } from './offline-bundle';
import { OfflineFaceData } from './models';
import { ToastService } from './toast.service';

describe('event face update notifications', () => {
  const dismiss = vi.fn();
  const eventUpdate = vi.fn(() => ({ dismiss }));
  let notices: FaceDataNotices;
  let leave: () => void;

  function visit(id: number) {
    const params = new BehaviorSubject(convertToParamMap({ id }));
    const route = {
      paramMap: params,
      get snapshot() {
        return { paramMap: params.value };
      },
    };
    notices.watch(
      route as unknown as ActivatedRoute,
      {
        onDestroy: (cb: () => void) => {
          leave = cb;
          return () => {};
        },
      } as DestroyRef,
    );
    return params;
  }

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [{ provide: ToastService, useValue: { eventUpdate } }],
    });
    notices = TestBed.inject(FaceDataNotices);
  });
  afterEach(() => leave?.());

  it('announces a committed change only on its event and only once across visits', () => {
    const params = visit(8);
    notices.committed(7, { added: 1, updated: 0 });
    expect(eventUpdate).not.toHaveBeenCalled();
    params.next(convertToParamMap({ id: 7 }));
    expect(eventUpdate).toHaveBeenCalledExactlyOnceWith(
      'A new face was added to the local bundle for this event.',
    );
    leave();
    expect(dismiss).toHaveBeenCalled();
    visit(7);
    notices.committed(7, { added: 0, updated: 0 });
    expect(eventUpdate).toHaveBeenCalledTimes(1);
    notices.committed(7, { added: 0, updated: 1 });
    expect(eventUpdate).toHaveBeenLastCalledWith(
      'Face data was updated in the local bundle for this event.',
    );
  });

  it('keeps updates pending after leaving the event', () => {
    visit(7);
    leave();
    notices.committed(7, { added: 2, updated: 0 });
    expect(eventUpdate).not.toHaveBeenCalled();
    visit(7);
    expect(eventUpdate).toHaveBeenCalledExactlyOnceWith(
      '2 new faces were added to the local bundle for this event.',
    );
  });

  it('compares actual templates on full and partial refreshes', () => {
    const data: OfflineFaceData = {
      embeddingModel: 'model',
      matchThreshold: 0.4,
      topK: 3,
      people: [{ personId: 'u1', name: 'First', templates: [[1, 0]] }],
    };
    expect(compareFaces(data, structuredClone(data))).toEqual({ added: 0, updated: 0 });
    expect(
      compareFaces(data, {
        ...data,
        people: [
          { ...data.people[0], templates: [[0, 1]] },
          { ...data.people[0], personId: 'u2' },
        ],
      }),
    ).toEqual({ added: 1, updated: 1 });
    expect(compareFaces(data, { ...data, people: [] })).toEqual({ added: 0, updated: 0 });
  });
});
