import { TtlStore } from '../ttl-store';

describe('TtlStore', () => {
  const withClock = () => {
    let now = 1_000;
    const store = new TtlStore<string>(100, () => now);
    const advance = (ms: number) => {
      now += ms;
    };

    return { store, advance };
  };

  it('returns a value before it expires', () => {
    const { store, advance } = withClock();
    store.set('a', 'one');
    advance(99);

    expect(store.get('a')).toBe('one');
  });

  it('drops a value once its ttl has passed', () => {
    const { store, advance } = withClock();
    store.set('a', 'one');
    advance(100);

    expect(store.get('a')).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it('take returns the value once', () => {
    const { store } = withClock();
    store.set('a', 'one');

    expect(store.take('a')).toBe('one');
    expect(store.take('a')).toBeUndefined();
  });

  it('sweeps expired entries on set', () => {
    const { store, advance } = withClock();
    store.set('a', 'one');
    advance(100);
    store.set('b', 'two');

    expect(store.size).toBe(1);
  });

  it('keeps an entry for its own ttl when one is given', () => {
    const { store, advance } = withClock();
    store.set('short', 'one', 10);
    store.set('long', 'two', 500);
    advance(10);

    expect(store.get('short')).toBeUndefined();

    advance(489);
    expect(store.get('long')).toBe('two');

    advance(1);
    expect(store.get('long')).toBeUndefined();
  });

  it('drops the entries set longest ago once it is over its limit', () => {
    const store = new TtlStore<string>(100, () => 1_000, 2);
    store.set('a', 'one');
    store.set('b', 'two');
    store.set('a', 'again');
    store.set('c', 'three');

    expect(store.size).toBe(2);
    expect(store.get('b')).toBeUndefined();
    expect(store.get('a')).toBe('again');
    expect(store.get('c')).toBe('three');
  });
});
