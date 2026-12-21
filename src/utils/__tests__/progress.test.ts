import { ProgressNotifier, ProgressExtra } from '../progress';

describe('ProgressNotifier', () => {
  describe('when progressToken is provided', () => {
    it('sends progress notification', async () => {
      const mockSendNotification = jest.fn().mockResolvedValue(undefined);
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: mockSendNotification,
        sendRequest: jest.fn(),
        _meta: {
          progressToken: 'token-456',
        },
      };

      const notifier = new ProgressNotifier(extra);
      await notifier.notify('Processing...', 0.5, 1);

      expect(mockSendNotification).toHaveBeenCalledWith({
        method: 'notifications/progress',
        params: {
          progressToken: 'token-456',
          progress: 0.5,
          total: 1,
          message: 'Processing...',
        },
      });
    });

    it('sends notification with default progress values', async () => {
      const mockSendNotification = jest.fn().mockResolvedValue(undefined);
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: mockSendNotification,
        sendRequest: jest.fn(),
        _meta: {
          progressToken: 'token-456',
        },
      };

      const notifier = new ProgressNotifier(extra);
      await notifier.notify('Starting...');

      expect(mockSendNotification).toHaveBeenCalledWith({
        method: 'notifications/progress',
        params: {
          progressToken: 'token-456',
          progress: 0,
          total: 1,
          message: 'Starting...',
        },
      });
    });

    it('schedules delayed notification', async () => {
      jest.useFakeTimers();

      const mockSendNotification = jest.fn().mockResolvedValue(undefined);
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: mockSendNotification,
        sendRequest: jest.fn(),
        _meta: {
          progressToken: 'token-456',
        },
      };

      const notifier = new ProgressNotifier(extra);
      const timeout = await notifier.notifyAfterDelay('Waiting...', 3000);

      expect(timeout).not.toBeNull();
      expect(mockSendNotification).not.toHaveBeenCalled();

      jest.advanceTimersByTime(3000);
      await Promise.resolve();

      expect(mockSendNotification).toHaveBeenCalledWith({
        method: 'notifications/progress',
        params: {
          progressToken: 'token-456',
          progress: 0,
          total: 1,
          message: 'Waiting...',
        },
      });

      if (timeout) {
        clearTimeout(timeout);
      }
      jest.useRealTimers();
    });

    it('silently ignores errors from sendNotification', async () => {
      const mockSendNotification = jest.fn().mockRejectedValue(new Error('Network error'));
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: mockSendNotification,
        sendRequest: jest.fn(),
        _meta: {
          progressToken: 'token-456',
        },
      };

      const notifier = new ProgressNotifier(extra);
      
      await expect(notifier.notify('Processing...')).resolves.toBeUndefined();
    });
  });

  describe('when progressToken is NOT provided', () => {
    it('does not send notification when progressToken is missing', async () => {
      const mockSendNotification = jest.fn().mockResolvedValue(undefined);
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: mockSendNotification,
        sendRequest: jest.fn(),
        _meta: {},
      };

      const notifier = new ProgressNotifier(extra);
      await notifier.notify('Processing...', 0.5, 1);

      expect(mockSendNotification).not.toHaveBeenCalled();
    });

    it('does not send notification when _meta is missing', async () => {
      const mockSendNotification = jest.fn().mockResolvedValue(undefined);
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: mockSendNotification,
        sendRequest: jest.fn(),
      };

      const notifier = new ProgressNotifier(extra);
      await notifier.notify('Processing...', 0.5, 1);

      expect(mockSendNotification).not.toHaveBeenCalled();
    });

    it('does not schedule delayed notification', async () => {
      const extra: ProgressExtra = {
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification: jest.fn(),
        sendRequest: jest.fn(),
      };

      const notifier = new ProgressNotifier(extra);
      const timeout = await notifier.notifyAfterDelay('Waiting...', 3000);

      expect(timeout).toBeNull();
    });
  });

  describe('when extra is undefined', () => {
    it('does not throw when extra is undefined', async () => {
      const notifier = new ProgressNotifier(undefined);
      await expect(notifier.notify('Processing...')).resolves.toBeUndefined();
    });

    it('returns null for delayed notification', async () => {
      const notifier = new ProgressNotifier(undefined);
      const timeout = await notifier.notifyAfterDelay('Waiting...', 3000);
      expect(timeout).toBeNull();
    });
  });

  describe('waiting notifications', () => {
    const INITIAL_DELAY_MS = 3000;
    const INTERVAL_MS = 5000;

    const createNotifier = () => {
      const sendNotification = jest.fn().mockResolvedValue(undefined);
      const notifier = new ProgressNotifier({
        signal: new AbortController().signal,
        requestId: 'req-123',
        sendNotification,
        sendRequest: jest.fn(),
        _meta: { progressToken: 'token-456' },
      });

      return { notifier, sendNotification };
    };

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('sends after the initial delay and then on every interval', () => {
      const { notifier, sendNotification } = createNotifier();

      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);

      jest.advanceTimersByTime(INITIAL_DELAY_MS - 1);
      expect(sendNotification).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(sendNotification).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(INTERVAL_MS);
      expect(sendNotification).toHaveBeenCalledTimes(2);

      notifier.stopWaitingNotifications();
    });

    it('leaves no timers when stopped before the initial delay', () => {
      const { notifier, sendNotification } = createNotifier();

      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);
      jest.advanceTimersByTime(INITIAL_DELAY_MS - 1);
      notifier.stopWaitingNotifications();

      expect(jest.getTimerCount()).toBe(0);

      jest.advanceTimersByTime(60_000);
      expect(sendNotification).not.toHaveBeenCalled();
    });

    it('leaves no timers when stopped after the initial delay', () => {
      const { notifier, sendNotification } = createNotifier();

      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);
      jest.advanceTimersByTime(INITIAL_DELAY_MS);
      expect(sendNotification).toHaveBeenCalledTimes(1);

      notifier.stopWaitingNotifications();

      expect(jest.getTimerCount()).toBe(0);

      jest.advanceTimersByTime(60_000);
      expect(sendNotification).toHaveBeenCalledTimes(1);
    });

    it('does not restart after being stopped', () => {
      const { notifier, sendNotification } = createNotifier();

      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);
      notifier.stopWaitingNotifications();
      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);

      expect(jest.getTimerCount()).toBe(0);

      jest.advanceTimersByTime(60_000);
      expect(sendNotification).not.toHaveBeenCalled();
    });

    it.each([
      ['while the initial delay is pending', INITIAL_DELAY_MS - 1],
      ['while the interval is running', INITIAL_DELAY_MS],
    ])('ignores a second start %s', (_, elapsedMs) => {
      const { notifier } = createNotifier();

      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);
      jest.advanceTimersByTime(elapsedMs);
      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);

      expect(jest.getTimerCount()).toBe(1);

      notifier.stopWaitingNotifications();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('allows stop without start and repeated stops', () => {
      const { notifier } = createNotifier();

      expect(() => {
        notifier.stopWaitingNotifications();
        notifier.stopWaitingNotifications();
      }).not.toThrow();
    });

    it('does not schedule anything without a progress token', () => {
      const notifier = new ProgressNotifier(undefined);

      notifier.startWaitingNotifications(INITIAL_DELAY_MS, INTERVAL_MS);

      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('getElapsedMs', () => {
    it('returns elapsed time since construction', async () => {
      jest.useFakeTimers();
      
      const notifier = new ProgressNotifier(undefined);
      
      expect(notifier.getElapsedMs()).toBe(0);
      
      jest.advanceTimersByTime(1500);
      expect(notifier.getElapsedMs()).toBe(1500);
      
      jest.advanceTimersByTime(500);
      expect(notifier.getElapsedMs()).toBe(2000);
      
      jest.useRealTimers();
    });
  });
});
