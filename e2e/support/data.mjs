// Fixture data shaped like the RealWorld API responses.
const IMAGES = 'https://images.conduit.test';

export const jake = {
  email: 'jake@jake.jake',
  token: 'jwt.jake.token',
  username: 'jake',
  bio: 'I work at statefarm',
  image: `${IMAGES}/jake.png`
};

export const anna = {
  email: 'anna@example.com',
  token: 'jwt.anna.token',
  username: 'anna',
  bio: 'Dragon trainer',
  image: `${IMAGES}/anna.png`
};

export const bob = {
  email: 'bob@example.com',
  token: 'jwt.bob.token',
  username: 'bob',
  bio: 'I write about tags',
  image: `${IMAGES}/bob.png`
};

export function profileOf(user, following = false) {
  return { username: user.username, bio: user.bio, image: user.image, following };
}

export function makeArticle(overrides = {}) {
  const { author = anna, ...rest } = overrides;
  return {
    slug: 'how-to-train-your-dragon',
    title: 'How to train your dragon',
    description: 'Ever wonder how?',
    body: 'It takes a Jacobian',
    tagList: ['dragons', 'training'],
    createdAt: '2024-01-15T12:00:00.000Z',
    updatedAt: '2024-01-15T12:00:00.000Z',
    favorited: false,
    favoritesCount: 0,
    author: profileOf(author),
    ...rest
  };
}

// A page of `count` articles whose slugs and titles carry `prefix` and their
// position, e.g. global-1, global-2, ...
export function articlePage(prefix, count, { start = 1, author = anna, articlesCount } = {}) {
  const articles = [];
  for (let i = start; i < start + count; i++) {
    articles.push(makeArticle({
      slug: `${prefix}-${i}`,
      title: `${prefix} article ${i}`,
      description: `About ${prefix} ${i}`,
      tagList: [prefix],
      favoritesCount: i,
      author
    }));
  }
  return { articles, articlesCount: articlesCount === undefined ? count : articlesCount };
}

export const tags = { tags: ['dragons', 'training', 'hello world&co'] };
