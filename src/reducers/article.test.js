import { describe, it, expect } from 'vitest';
import article from './article';
import { ADD_COMMENT, ARTICLE_PAGE_LOADED, ARTICLE_PAGE_UNLOADED, DELETE_COMMENT } from '../constants/actionTypes';

const c1 = { id: 1, body: 'first' };
const c2 = { id: 2, body: 'second' };

describe('article reducer', () => {
  it('starts empty', () => {
    expect(article(undefined, { type: '@@INIT' })).toEqual({});
  });

  it('stores the article and its comments on ARTICLE_PAGE_LOADED', () => {
    expect(article({}, { type: ARTICLE_PAGE_LOADED, payload: [{ article: { slug: 's' } }, { comments: [c1] }] }))
      .toEqual({ article: { slug: 's' }, comments: [c1] });
  });

  // Baseline §7 defect 6.
  it('throws when ARTICLE_PAGE_LOADED carries an error (baseline §7 defect 6)', () => {
    expect(() => article({}, { type: ARTICLE_PAGE_LOADED, error: true, payload: { errors: {} } })).toThrow(TypeError);
  });

  it('resets on ARTICLE_PAGE_UNLOADED', () => {
    expect(article({ article: {} }, { type: ARTICLE_PAGE_UNLOADED })).toEqual({});
  });

  it('appends a posted comment and clears errors', () => {
    expect(article({ comments: [c1], commentErrors: { body: ['x'] } }, { type: ADD_COMMENT, payload: { comment: c2 } }))
      .toEqual({ comments: [c1, c2], commentErrors: null });
  });

  it('starts the list when there were no comments', () => {
    expect(article({}, { type: ADD_COMMENT, payload: { comment: c1 } }))
      .toEqual({ comments: [c1], commentErrors: null });
  });

  // Pre-existing finding B: a failed comment empties the comment list.
  it('stores the errors and drops the comment list when posting fails', () => {
    const errors = { body: ["can't be blank"] };
    expect(article({ comments: [c1] }, { type: ADD_COMMENT, error: true, payload: { errors } }))
      .toEqual({ comments: null, commentErrors: errors });
  });

  it('removes a deleted comment by id', () => {
    expect(article({ comments: [c1, c2] }, { type: DELETE_COMMENT, commentId: 1 }))
      .toEqual({ comments: [c2] });
  });
});
