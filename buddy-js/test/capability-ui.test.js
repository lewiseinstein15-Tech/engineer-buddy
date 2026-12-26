import {test} from 'node:test';import assert from 'node:assert/strict';
import {renderCapabilityInspection} from '../src/terminal/capability-ui.js';
import {SLASH_COMMANDS,SLASH_DESCRIPTIONS} from '../src/terminal/repl.js';
test('original TUI exposes a read-only honest catalog with category filtering',()=>{
 assert.equal(SLASH_COMMANDS.filter(c=>c==='capabilities').length,1);assert.match(SLASH_DESCRIPTIONS.capabilities,/not authorization/);
 const text=renderCapabilityInspection();assert.match(text,/listing does not grant permission/);assert.match(text,/not evaluated/);assert.match(text,/MCP client/);
 const workers=renderCapabilityInspection('worker');assert.match(workers,/OpenHands SDK/);assert.doesNotMatch(workers,/MCP client/);
 assert.match(renderCapabilityInspection('model'),/No curated entries/);assert.match(renderCapabilityInspection('bad\u001b[2J'),/Unknown category/);
});
