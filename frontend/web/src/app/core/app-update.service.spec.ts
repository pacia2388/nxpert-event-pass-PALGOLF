import { TestBed } from '@angular/core/testing';
import { SwUpdate } from '@angular/service-worker';
import { NEVER, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AppUpdateService } from './app-update.service';

describe('app update service', () => {
  function service(sw: Partial<SwUpdate>): AppUpdateService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: SwUpdate, useValue: sw }] });
    return TestBed.inject(AppUpdateService);
  }

  it('does nothing when the service worker is disabled', () => {
    const checkForUpdate = vi.fn();
    const svc = service({ isEnabled: false, checkForUpdate } as Partial<SwUpdate>);

    expect(svc.ready()).toBe(false);
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it('becomes ready when a downloaded version is waiting', () => {
    const updates = new Subject<{ type: string }>();
    const svc = service({
      isEnabled: true,
      versionUpdates: updates.asObservable(),
      checkForUpdate: vi.fn().mockResolvedValue(false),
    } as unknown as Partial<SwUpdate>);

    updates.next({ type: 'NO_NEW_VERSION_DETECTED' });
    expect(svc.ready()).toBe(false);

    updates.next({ type: 'VERSION_READY' });
    expect(svc.ready()).toBe(true);
  });

  it('checks when the tab becomes visible and when the connection returns', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const checkForUpdate = vi.fn().mockResolvedValue(false);
    try {
      service({ isEnabled: true, versionUpdates: NEVER, checkForUpdate });

      document.dispatchEvent(new Event('visibilitychange'));
      expect(checkForUpdate).toHaveBeenCalledTimes(1);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(checkForUpdate).toHaveBeenCalledTimes(2);

      globalThis.dispatchEvent(new Event('online'));
      expect(checkForUpdate).toHaveBeenCalledTimes(3);

      TestBed.resetTestingModule();
      globalThis.dispatchEvent(new Event('online'));
      expect(checkForUpdate).toHaveBeenCalledTimes(3);
    } finally {
      visibility.mockRestore();
    }
  });

  it('becomes ready when an explicit check downloads a version without a ready event', async () => {
    const checkForUpdate = vi.fn().mockResolvedValue(true);
    const svc = service({ isEnabled: true, versionUpdates: NEVER, checkForUpdate });

    await vi.waitFor(() => expect(svc.ready()).toBe(true));
  });

  it('shows the installed notice once when the running build changes', () => {
    const entry = document.createElement('script');
    entry.type = 'module';
    entry.src = 'main-FIRST.js';
    document.body.append(entry);
    const worker = {
      isEnabled: true,
      versionUpdates: NEVER,
      checkForUpdate: vi.fn().mockResolvedValue(false),
    };

    try {
      expect(service(worker).installed()).toBe(false);

      entry.src = 'main-SECOND.js';
      const updated = service(worker);
      expect(updated.installed()).toBe(true);
      updated.dismissInstalled();
      expect(updated.installed()).toBe(false);
      expect(service(worker).installed()).toBe(false);
    } finally {
      entry.remove();
      localStorage.removeItem('evt_last_frontend_build');
    }
  });
});
