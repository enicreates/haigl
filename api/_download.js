// Safe download of a pasted video link: public addresses only (blocks SSRF)
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const fs = require('fs');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const blocked = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
 ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]
  .forEach(([ip, bits]) => blocked.addSubnet(ip, bits, 'ipv4'));
const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
blocked.addSubnet('2001::', 32, 'ipv6');

function isPublic(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  return global6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

// Checked at connection time, so DNS cannot change after validation
function lookup(host, options, callback) {
  dns.lookup(host, { all: true }, (error, list) => {
    if (error || !list.length || !list.every(a => isPublic(a.address))) return callback(error || new Error('BLOCKED'));
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

async function download(link, file, maxBytes, signal = AbortSignal.timeout(30000), redirects = 3) {
  const url = new URL(link);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || (net.isIP(host) && !isPublic(host))) {
    throw new Error('BLOCKED');
  }
  const response = await new Promise((resolve, reject) => {
    (url.protocol === 'https:' ? https : http).get(url, { lookup, signal }, resolve).on('error', reject);
  });
  if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location && redirects) {
    response.resume();
    return download(new URL(response.headers.location, url).href, file, maxBytes, signal, redirects - 1);
  }
  if (response.statusCode !== 200 || Number(response.headers['content-length']) > maxBytes) {
    response.destroy();
    throw new Error('BAD_RESPONSE');
  }
  let total = 0;
  const limit = new Transform({
    transform(chunk, _, done) {
      total += chunk.length;
      done(total > maxBytes ? new Error('TOO_LARGE') : null, chunk);
    }
  });
  await pipeline(response, limit, fs.createWriteStream(file), { signal });
}

module.exports = { download, isPublic };
