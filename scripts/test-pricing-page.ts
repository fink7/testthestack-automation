// node scripts/test-pricing-page.ts 25
// The invented tool's pricing page for the end-to-end test, on this computer only. The price comes from the argument.
import { createServer } from 'node:http';

const price = process.argv[2] ?? '20';
createServer((req, res) => {
  if (req.url !== '/pricing') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' }).end(
    `<title>Monitor Test pricing</title><h1>Plans</h1><h2>Starter</h2><p>For testing the price monitor</p><p>$${price}/month</p><p>Questions</p>`);
}).listen(8790, '127.0.0.1', () => console.log(`test pricing page: Starter $${price}/month on http://127.0.0.1:8790/pricing`));
