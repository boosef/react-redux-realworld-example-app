import { describe, it, expect } from 'vitest';
import auth from './auth';
import {
  ASYNC_START,
  LOGIN,
  LOGIN_PAGE_UNLOADED,
  REGISTER,
  REGISTER_PAGE_UNLOADED,
  UPDATE_FIELD_AUTH
} from '../constants/actionTypes';

describe('auth reducer', () => {
  it('starts empty', () => {
    expect(auth(undefined, { type: '@@INIT' })).toEqual({});
  });

  it('stores a typed field under its key', () => {
    const state = auth({ email: 'a@b.c' }, { type: UPDATE_FIELD_AUTH, key: 'password', value: 'secret' });
    expect(state).toEqual({ email: 'a@b.c', password: 'secret' });
  });

  it.each([LOGIN, REGISTER])('marks %s in progress when its request starts', type => {
    expect(auth({ email: 'a@b.c' }, { type: ASYNC_START, subtype: type }))
      .toEqual({ email: 'a@b.c', inProgress: true });
  });

  it('ignores other requests starting', () => {
    const state = { email: 'a@b.c' };
    expect(auth(state, { type: ASYNC_START, subtype: 'HOME_PAGE_LOADED' })).toBe(state);
  });

  it.each([LOGIN, REGISTER])('clears progress and errors when %s succeeds', type => {
    const state = auth({ inProgress: true, errors: { email: ['bad'] } }, { type, payload: { user: {} } });
    expect(state).toEqual({ inProgress: false, errors: null });
  });

  it.each([LOGIN, REGISTER])('keeps the server errors when %s fails', type => {
    const errors = { 'email or password': ['is invalid'] };
    const state = auth({ inProgress: true }, { type, error: true, payload: { errors } });
    expect(state).toEqual({ inProgress: false, errors });
  });

  it.each([LOGIN_PAGE_UNLOADED, REGISTER_PAGE_UNLOADED])('resets on %s', type => {
    expect(auth({ email: 'a@b.c', errors: {} }, { type })).toEqual({});
  });
});
