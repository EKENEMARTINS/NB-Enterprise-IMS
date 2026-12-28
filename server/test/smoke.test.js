const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('server syntax and security guards present', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(src, /requireAdmin/);
    assert.match(src, /tooManyAttempts/);
    assert.match(src, /app\.use\('\/server'/);
    assert.doesNotMatch(src, /TURSO_AUTH_TOKEN\s*=\s*['"][^'"]+['"]/);
});
test('frontend escapes user text', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'script.js'), 'utf8');
    assert.match(src, /function escapeHtml/);
});
