const locks = new Set();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const withLock = async <T>(
  resourceId: string,
  fn: () => Promise<T>,
  options?: { skipOnLocked: boolean },
): Promise<T> => {
  if (locks.has(resourceId)) {
    if (options?.skipOnLocked) {
      return null as T;
    }

    while (locks.has(resourceId)) {
      await wait(100);
    }
  }

  locks.add(resourceId);

  try {
    return await fn();
  } finally {
    locks.delete(resourceId);
  }
};

// --- locks

export const getSessionLockKey = (sessionId: string) => `session:${sessionId}`;
