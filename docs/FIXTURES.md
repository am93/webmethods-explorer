# Scan fixtures (FixtureInventorySource)

`FixtureInventorySource` reads a directory of JSON files in **our normalized shape** (not the
Integration Server wire format - that is UNVERIFIED, see docs/IS_API_NOTES.md). It is used by
the scan tests and doubles as a demo mode: create an instance with

```json
{"scan_config": {"source": "fixture", "fixture_dir": "/abs/path/to/backend/tests/fixtures/sample"}}
```

and start a scan; no password/credentials are needed for fixture instances.

## Layout

```
<fixture_dir>/
  packages.json                      {"packages":[{name, version, enabled, description}]}
  asset_types.json                   optional; ["flow","java",...]
  failures.json                      optional; {"packages": {"<pkg>": {"error": "...", "category": "api|timeout|permission", "retryable": false}}}
  packages/<pkg>/assets.json         {"assets":[Asset...]}
  packages/<pkg>/checksums.json      optional; {"checksums":[{qualified_name, asset_type, checksum}]}
                                     absent => get_checksums() returns None => scanner hashes locally
  packages/<pkg>/adapters.json       optional; {"assets":[Asset...]} (adapter connections/listeners/...)
```

`Asset` fields (all optional except `qualified_name`):
`qualified_name` (`ns.folder:name`), `asset_type`, `subtype`, `display_name`, `description`,
`visibility`, `deprecated`, `version`, `tags`, `source`, `last_modified_at` (ISO 8601), `raw`
(any JSON), `checksum`, `references` / `dependents` (list of `{qualified_name, asset_type?,
package?, relationship_type?}` or plain strings), `references_error`, `dependents_error`,
`extraction_status` (`ok|partial|error`), `extraction_error`.

Direction: `references` of X naming Y => X -> Y. `dependents` of X naming Y => Y -> X.

## Shipped sets (`backend/tests/fixtures/`)

* `sample/` - 3 packages (`AcmeCore`, `AcmeOrders`, `AcmeAdapters`), 13 assets: flow, java,
  adapter service, document, REST descriptor, trigger, adapter connection; cross-package
  references; one unresolved reference (`acme.legacy.billing:charge`); one extraction error
  (`acme.orders.flows:broken`); one `references_error`; `AcmeOrders` has no `checksums.json`, and `validate`/`orderTrigger` carry no checksum (local-hash fallback).
* `sample_v2/` - the "checksum change" scenario relative to `sample/`: `processOrder`
  changed (new checksum, description, extra reference), `cancelOrder` added,
  `legacyInsert` removed. Scan `sample` then `sample_v2` (copy the directory, or point the
  instance's `fixture_dir` at the other one).

The files are generated, but hand-editable; keep `asset_type` values canonical
(see `app/scanner/asset_types.py`) so checksum keys match.
