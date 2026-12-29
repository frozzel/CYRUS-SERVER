// His LinkedIn posts: what is drafted, what is live and what he decided not to use.
const { Post, Event } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { easternDay } = require('./dates');
const { logEvent } = require('./events');
const { MemoryError } = require('./errors');

const isLink = (url) => /^https?:\/\//i.test(url);
// The long number in a LinkedIn link, which stays the same however the link was copied.
const numberIn = (url) => /\d{15,}/.exec(url || '')?.[0];

// A plain day has no time, so it counts as midday. Today is now, because midday may still be ahead.
function when(value) {
  const today = easternDay(new Date());
  const date = !value || value === today ? new Date() : new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T17:00:00Z` : value);
  if (Number.isNaN(date.getTime())) throw new MemoryError('postedAt is not a date. Use YYYY-MM-DD.');
  if (date > new Date(Date.now() + 5 * 60 * 1000)) throw new MemoryError('postedAt is in the future.');
  return date;
}

// Drafts first, then the live ones, newest first.
async function listPosts() {
  const posts = await Post.find().select('-loggedBy').lean();
  const rank = { draft: 0, posted: 1, dropped: 2 };
  const dateOf = (p) => new Date(p.postedAt || p.createdAt).getTime();
  posts.sort((a, b) => rank[a.status] - rank[b.status] || dateOf(b) - dateOf(a));
  log.ok('post list ready', { posts: posts.length });
  return { posts: posts.map(({ _id, ...post }) => ({ postId: _id, ...post })) };
}

// Adds a post, or changes the fields that are given. Going live also shows on the Activity page.
async function savePost({ postId, postedAt, loggedBy = 'chat', ...input }) {
  const fields = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
  for (const name of ['url', 'ideasUrl']) if (fields[name] && !isLink(fields[name])) throw new MemoryError(`${name} must be a web link.`);
  let post = postId ? await Post.findById(postId) : null;
  if (postId && !post) throw new MemoryError(`No post "${postId}".`);
  const added = !post;
  if (added) {
    const _id = slugify(fields.topic);
    if (!_id) throw new MemoryError('Give the topic of the post.');
    if (await Post.exists({ _id })) throw new MemoryError(`That topic is already saved as "${_id}". To change it, give that postId.`);
    post = new Post({ _id, loggedBy });
  }
  const wasPosted = !added && post.status === 'posted';
  if (!fields.status && (fields.url || postedAt)) fields.status = 'posted'; // it has a link or a day, so it is live
  post.set(fields);
  if (post.status !== 'posted') post.postedAt = undefined;
  else if (postedAt || !post.postedAt) post.postedAt = when(postedAt);
  await post.save();
  log.ok(added ? 'post added' : 'post updated', { id: post.id, status: post.status });

  if (post.status === 'posted' && !wasPosted) {
    const number = numberIn(post.url);
    const known = number && await Event.exists({ kind: 'post', link: new RegExp(number) }); // logged before this list existed
    if (!known) await logEvent({ source: 'manual', sourceId: `post-${post.id}`, at: post.postedAt, kind: 'post', channel: 'linkedin', direction: 'out', summary: `LinkedIn post published: ${post.topic}`, ...(post.url && { link: post.url }), loggedBy });
  }
  return { saved: true, added, postId: post.id, status: post.status, ...(post.status === 'posted' && !post.url && { missing: ['link to the post'] }) };
}

module.exports = { listPosts, savePost };
