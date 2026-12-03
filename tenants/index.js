// SPDX-License-Identifier: AGPL-3.0-only
// Register every shop here. The webhook looks up the shop by the Page ID Meta sends.
// One deployment can serve many Facebook Pages: add one file per shop.
import demo from './demo.js';

export const tenants = [demo];

export function findTenant(pageId) {
  return tenants.find((t) => String(t.pageId) === String(pageId)) || null;
}
