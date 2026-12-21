// Synthetic browser QA: serve the built frontend on 4201, with API URLs pointing to the isolated 3001 backend.
// This changes only response bytes, never application source or saved financial records.
const http = require('node:http'),
  fs = require('node:fs'),
  path = require('node:path');
const root = path.resolve(__dirname, '../../frontend/dist/frontend/browser');
http
  .createServer((req, res) => {
    const relative = decodeURIComponent(
      new URL(req.url, 'http://localhost:4201').pathname,
    ).replace(/^\/+/, '');
    let file = path.resolve(root, relative || 'index.html');
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
      file = path.join(root, 'index.html');
    const ext = path.extname(file),
      mime =
        {
          '.html': 'text/html',
          '.js': 'application/javascript',
          '.css': 'text/css',
          '.ico': 'image/x-icon',
        }[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-store');
    const data = fs.readFileSync(file);
    res.end(
      ext === '.js'
        ? data
            .toString()
            .replaceAll('http://localhost:3000', 'http://localhost:3001')
        : data,
    );
  })
  .listen(4201, 'localhost', () =>
    console.log('Synthetic frontend QA on http://localhost:4201; API on 3001.'),
  );
