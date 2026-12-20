import { describe, it, expect } from 'vitest';
import common from './common';
import {
  APP_LOAD,
  ARTICLE_PAGE_UNLOADED,
  ARTICLE_SUBMITTED,
  DELETE_ARTICLE,
  EDITOR_PAGE_UNLOADED,
  HOME_PAGE_UNLOADED,
  LOGIN,
  LOGIN_PAGE_UNLOADED,
  LOGOUT,
  PROFILE_FAVORITES_PAGE_UNLOADED,
  PROFILE_PAGE_UNLOADED,
  REDIRECT,
  REGISTER,
  REGISTER_PAGE_UNLOADED,
  SETTINGS_PAGE_UNLOADED,
  SETTINGS_SAVED
} from '../constants/actionTypes';

const user = { username: 'jake', token: 'jwt.token' };

describe('common reducer', () => {
  it('starts with the app name, no token and a view counter of 0', () => {
    expect(common(undefined, { type: '@@INIT' }))
      .toEqual({ appName: 'Conduit', token: null, viewChangeCounter: 0 });
  });

  it('marks the app loaded with the current user on APP_LOAD', () => {
    expect(common({ appName: 'Conduit' }, { type: APP_LOAD, token: 'jwt.token', payload: { user } }))
      .toEqual({ appName: 'Conduit', token: 'jwt.token', appLoaded: true, currentUser: user });
  });

  it('marks the app loaded with no user when there is no token', () => {
    expect(common({}, { type: APP_LOAD, token: undefined, payload: null }))
      .toEqual({ token: null, appLoaded: true, currentUser: null });
  });

  it('clears the redirect on REDIRECT', () => {
    expect(common({ redirectTo: '/' }, { type: REDIRECT })).toEqual({ redirectTo: null });
  });

  it('signs out and redirects home on LOGOUT', () => {
    expect(common({ token: 't', currentUser: user }, { type: LOGOUT }))
      .toEqual({ redirectTo: '/', token: null, currentUser: null });
  });

  it('redirects to the saved article on ARTICLE_SUBMITTED', () => {
    expect(common({}, { type: ARTICLE_SUBMITTED, payload: { article: { slug: 'how-to' } } }))
      .toEqual({ redirectTo: '/article/how-to' });
  });

  // Baseline §7 defect 5: a failed submission has no `article` in its
  // payload, and the reducer reads its slug anyway.
  it('throws when an article submission fails (baseline §7 defect 5)', () => {
    expect(() => common({}, { type: ARTICLE_SUBMITTED, error: true, payload: { errors: { title: ["can't be blank"] } } }))
      .toThrow(TypeError);
  });

  it('updates the user and redirects home when settings are saved', () => {
    expect(common({ currentUser: { username: 'old' } }, { type: SETTINGS_SAVED, payload: { user } }))
      .toEqual({ redirectTo: '/', currentUser: user });
  });

  // Pre-existing finding A: a failed save clears the current user, so the
  // header shows the signed-out links.
  it('clears the current user when saving settings fails', () => {
    expect(common({ currentUser: user }, { type: SETTINGS_SAVED, error: true, payload: { errors: {} } }))
      .toEqual({ redirectTo: null, currentUser: null });
  });

  it.each([LOGIN, REGISTER])('stores the user and token and redirects home after %s', type => {
    expect(common({}, { type, payload: { user } }))
      .toEqual({ redirectTo: '/', token: 'jwt.token', currentUser: user });
  });

  it.each([LOGIN, REGISTER])('keeps the user signed out when %s fails', type => {
    expect(common({}, { type, error: true, payload: { errors: {} } }))
      .toEqual({ redirectTo: null, token: null, currentUser: null });
  });

  it('redirects home after DELETE_ARTICLE', () => {
    expect(common({}, { type: DELETE_ARTICLE })).toEqual({ redirectTo: '/' });
  });

  it.each([
    ARTICLE_PAGE_UNLOADED,
    EDITOR_PAGE_UNLOADED,
    HOME_PAGE_UNLOADED,
    PROFILE_PAGE_UNLOADED,
    PROFILE_FAVORITES_PAGE_UNLOADED,
    SETTINGS_PAGE_UNLOADED,
    LOGIN_PAGE_UNLOADED,
    REGISTER_PAGE_UNLOADED
  ])('counts a view change on %s', type => {
    expect(common({ viewChangeCounter: 2 }, { type })).toEqual({ viewChangeCounter: 3 });
  });
});
