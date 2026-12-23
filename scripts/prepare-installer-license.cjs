// NSIS Unicode reads UTF-16LE. Preserve the owner's UTF-8 license source.
const fs = require('node:fs');
const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error('Faltan las rutas de licencia.');
fs.writeFileSync(destination, Buffer.from('\uFEFF' + fs.readFileSync(source, 'utf8'), 'utf16le'));
