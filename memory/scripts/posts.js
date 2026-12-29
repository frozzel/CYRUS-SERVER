// The LinkedIn posts, from the command line.
//   npm run memory:posts              shows them
//   npm run memory:posts -- --load    adds the ones in memory/private/posts.json that aren't saved yet
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { listPosts, savePost } = require('../services');

const FILE = path.join(__dirname, '..', 'private', 'posts.json');

(async () => {
  const load = process.argv.includes('--load');
  if (load && !fs.existsSync(FILE)) throw new Error('memory/private/posts.json is missing');
  await connect();
  if (load) {
    for (const post of JSON.parse(fs.readFileSync(FILE, 'utf8'))) {
      await savePost(post).catch((err) => { if (!/already saved as/.test(err.message)) throw err; log.skip('already saved', { topic: post.topic }); });
    }
  }
  const { posts } = await listPosts();
  console.table(posts.map((p) => ({ topic: p.topic.slice(0, 60), status: p.status, posted: p.postedAt ? p.postedAt.toISOString().slice(0, 10) : '', link: p.url ? 'yes' : 'no' })));
  log.ok(`PASS  ${posts.length} posts${load ? ' after loading' : ''}`);
})()
  .catch((err) => { log.fail('FAIL  posts', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
