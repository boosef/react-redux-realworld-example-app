import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import agent from './agent';
import { promiseMiddleware, localStorageMiddleware } from './middleware';
import { ASYNC_START, ASYNC_END, LOGIN, LOGOUT, REGISTER } from './constants/actionTypes';

// A promise-like payload whose callbacks the test calls by hand, so each
// outcome can be checked synchronously.
const deferred = () => {
  const payload = {};
  payload.then = (onResolve, onReject) => {
    payload.resolve = onResolve;
    payload.reject = onReject;
  };
  return payload;
};

const fakeStore = state => {
  const store = { state, dispatched: [] };
  store.getState = () => store.state;
  store.dispatch = action => { store.dispatched.push({ ...action }); };
  return store;
};

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('promiseMiddleware', () => {
  it('passes actions without a promise payload to the next middleware', () => {
    const store = fakeStore({ common: { viewChangeCounter: 0 } });
    const next = vi.fn();
    const action = { type: 'X', payload: { a: 1 } };
    promiseMiddleware(store)(next)(action);
    expect(next).toHaveBeenCalledWith(action);
    expect(store.dispatched).toEqual([]);
  });

  it('announces the request, then dispatches ASYNC_END and the action with the result', () => {
    const store = fakeStore({ common: { viewChangeCounter: 0 } });
    const next = vi.fn();
    const payload = deferred();
    expect(promiseMiddleware(store)(next)({ type: 'LOAD', payload })).toBeUndefined();
    expect(store.dispatched).toEqual([{ type: ASYNC_START, subtype: 'LOAD' }]);

    payload.resolve({ articles: [] });
    expect(store.dispatched.slice(1)).toEqual([
      { type: ASYNC_END, promise: { articles: [] } },
      { type: 'LOAD', payload: { articles: [] } }
    ]);
    expect(next).not.toHaveBeenCalled();
  });

  it('dispatches the action with error: true and the response body when the request fails', () => {
    const store = fakeStore({ common: { viewChangeCounter: 0 } });
    const payload = deferred();
    promiseMiddleware(store)(vi.fn())({ type: 'SAVE', payload });

    const body = { errors: { title: ["can't be blank"] } };
    payload.reject({ response: { body } });
    expect(store.dispatched.slice(1)).toEqual([
      { type: ASYNC_END, promise: body },
      { type: 'SAVE', payload: body, error: true }
    ]);
  });

  it('skips ASYNC_END for a failed request marked skipTracking', () => {
    const store = fakeStore({ common: { viewChangeCounter: 0 } });
    const payload = deferred();
    promiseMiddleware(store)(vi.fn())({ type: 'SAVE', payload, skipTracking: true });

    payload.reject({ response: { body: { errors: {} } } });
    expect(store.dispatched.slice(1)).toEqual([
      { type: 'SAVE', payload: { errors: {} }, error: true, skipTracking: true }
    ]);
  });

  // Baseline §7 defect 3: the counter is read from state.viewChangeCounter,
  // but it lives at state.common.viewChangeCounter, so a response that
  // arrives after the user changed page is still dispatched.
  it('still dispatches a response that arrives after the page changed (baseline §7 defect 3)', () => {
    const store = fakeStore({ common: { viewChangeCounter: 0 } });
    const payload = deferred();
    promiseMiddleware(store)(vi.fn())({ type: 'LOAD', payload });

    store.state = { common: { viewChangeCounter: 1 } };
    payload.resolve({ article: {} });
    expect(store.dispatched.map(a => a.type)).toEqual([ASYNC_START, ASYNC_END, 'LOAD']);
  });

  // Baseline §7 defect 4: a failure without a response (network or CORS
  // error) throws inside the rejection handler, so nothing is dispatched and
  // the request stays "in progress".
  it('throws on a failure without a response and dispatches nothing (baseline §7 defect 4)', () => {
    const store = fakeStore({ common: { viewChangeCounter: 0 } });
    const payload = deferred();
    promiseMiddleware(store)(vi.fn())({ type: 'LOAD', payload });

    expect(() => payload.reject(new Error('Network error'))).toThrow(TypeError);
    expect(store.dispatched).toEqual([{ type: ASYNC_START, subtype: 'LOAD' }]);
  });
});

describe('localStorageMiddleware', () => {
  let setItem;
  let setToken;

  beforeEach(() => {
    setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { setItem } });
    setToken = vi.spyOn(agent, 'setToken').mockImplementation(() => {});
  });

  it.each([LOGIN, REGISTER])('stores the token after a successful %s', type => {
    const next = vi.fn();
    const action = { type, payload: { user: { token: 'jwt.token' } } };
    localStorageMiddleware({})(next)(action);
    expect(setItem).toHaveBeenCalledWith('jwt', 'jwt.token');
    expect(setToken).toHaveBeenCalledWith('jwt.token');
    expect(next).toHaveBeenCalledWith(action);
  });

  it.each([LOGIN, REGISTER])('stores nothing when %s fails', type => {
    const next = vi.fn();
    const action = { type, error: true, payload: { errors: {} } };
    localStorageMiddleware({})(next)(action);
    expect(setItem).not.toHaveBeenCalled();
    expect(setToken).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(action);
  });

  it('empties the stored token on LOGOUT', () => {
    const next = vi.fn();
    localStorageMiddleware({})(next)({ type: LOGOUT });
    expect(setItem).toHaveBeenCalledWith('jwt', '');
    expect(setToken).toHaveBeenCalledWith(null);
    expect(next).toHaveBeenCalledWith({ type: LOGOUT });
  });

  it('passes other actions on untouched', () => {
    const next = vi.fn();
    localStorageMiddleware({})(next)({ type: 'X' });
    expect(setItem).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith({ type: 'X' });
  });
});
