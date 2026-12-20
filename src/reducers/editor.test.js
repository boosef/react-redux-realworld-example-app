import { describe, it, expect } from 'vitest';
import editor from './editor';
import {
  ADD_TAG,
  ARTICLE_SUBMITTED,
  ASYNC_START,
  EDITOR_PAGE_LOADED,
  EDITOR_PAGE_UNLOADED,
  REMOVE_TAG,
  UPDATE_FIELD_EDITOR
} from '../constants/actionTypes';

const loaded = { slug: 's', title: 'T', description: 'D', body: 'B', tagList: ['x'] };

describe('editor reducer', () => {
  it('starts empty', () => {
    expect(editor(undefined, { type: '@@INIT' })).toEqual({});
  });

  it('fills the form from an existing article', () => {
    expect(editor({}, { type: EDITOR_PAGE_LOADED, payload: { article: loaded } })).toEqual({
      articleSlug: 's', title: 'T', description: 'D', body: 'B', tagInput: '', tagList: ['x']
    });
  });

  it('starts a blank form for a new article', () => {
    expect(editor({}, { type: EDITOR_PAGE_LOADED, payload: null })).toEqual({
      articleSlug: '', title: '', description: '', body: '', tagInput: '', tagList: []
    });
  });

  it('resets on EDITOR_PAGE_UNLOADED', () => {
    expect(editor({ title: 'T' }, { type: EDITOR_PAGE_UNLOADED })).toEqual({});
  });

  it('marks a submission in progress', () => {
    expect(editor({ title: 'T' }, { type: ASYNC_START, subtype: ARTICLE_SUBMITTED }))
      .toEqual({ title: 'T', inProgress: true });
  });

  it('ignores other requests starting', () => {
    const state = { title: 'T' };
    expect(editor(state, { type: ASYNC_START, subtype: 'HOME_PAGE_LOADED' })).toBe(state);
  });

  it('clears progress and errors when the submission succeeds', () => {
    expect(editor({ inProgress: true, errors: {} }, { type: ARTICLE_SUBMITTED, payload: { article: loaded } }))
      .toEqual({ inProgress: null, errors: null });
  });

  it('keeps the server errors when the submission fails', () => {
    const errors = { title: ["can't be blank"] };
    expect(editor({ inProgress: true }, { type: ARTICLE_SUBMITTED, error: true, payload: { errors } }))
      .toEqual({ inProgress: null, errors });
  });

  it('adds the typed tag and clears the input', () => {
    expect(editor({ tagList: ['x'], tagInput: 'y' }, { type: ADD_TAG }))
      .toEqual({ tagList: ['x', 'y'], tagInput: '' });
  });

  it('removes a tag', () => {
    expect(editor({ tagList: ['x', 'y'] }, { type: REMOVE_TAG, tag: 'x' })).toEqual({ tagList: ['y'] });
  });

  it('stores a typed field under its key', () => {
    expect(editor({ title: 'T' }, { type: UPDATE_FIELD_EDITOR, key: 'body', value: 'text' }))
      .toEqual({ title: 'T', body: 'text' });
  });
});
