// Invoice Bulk Upload, Serial No Transfer and the MGR Asset Dashboard moved from Quotations to
// Inventory (client, 2026-12-01) without changing anybody's access. Run: npm test (node --test)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MENU_GROUPS, resolvePermissions, DEFAULT_ROLE_PERMISSIONS } = require('../config/authorization');

const MOVED = ['master_serials', 'master_serials_view_details', 'master_serials_edit', 'master_serial_transfer', 'mgr_asset_dashboard'];
const childrenOf = (key) => MENU_GROUPS.find((group) => group.key === key).children.map((child) => child.key);

test('the asset screens are under Inventory, not Quotations; Own Assets keeps its own switches', () => {
    MOVED.forEach((key) => {
        assert.ok(childrenOf('inventory').includes(key), `${key} in Inventory`);
        assert.ok(!childrenOf('quotation').includes(key), `${key} not in Quotations`);
    });
    assert.deepEqual(childrenOf('own_assets'), ['own_assets_manager', 'own_assets_mine', 'own_assets_team']);
});

test('a role saved with module switches only keeps the switch these screens had', () => {
    const quotationsOnly = resolvePermissions('it_team', { quotation: true, inventory: false, master: false });
    assert.equal(quotationsOnly.mgr_asset_dashboard, true);
    assert.equal(quotationsOnly.master_serials, false); // still follows Master, as before
    const masterOnly = resolvePermissions('it_team', { master: true, inventory: false, quotation: false });
    assert.equal(masterOnly.master_serials, true);
    assert.equal(masterOnly.master_serial_transfer, true);
    assert.equal(masterOnly.mgr_asset_dashboard, false);
});

test('default roles: managers keep the screens, sales still does not get them, employees keep My Assets', () => {
    MOVED.filter((key) => key !== 'master_serials_edit').forEach((key) => assert.equal(DEFAULT_ROLE_PERMISSIONS.manager[key], true, key));
    MOVED.forEach((key) => assert.equal(DEFAULT_ROLE_PERMISSIONS.sales[key], false, key));
    const employee = resolvePermissions('employee', {});
    ['own_assets_manager', 'own_assets_mine', 'own_assets_team'].forEach((key) => assert.equal(employee[key], true, key));
});
