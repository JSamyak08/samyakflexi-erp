import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFilmSubstrateLine, filmTypeHasKnownDensity } from '../src/utils/filmSubstrateLine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const filmStock = {
  id: 'INVT-0152',
  itemCode: 'INVT-0152',
  itemName: 'METBOPP-610-18',
  category: 'Film Substrates',
  filmType: 'Metalised BOPP',
  micron: 18,
  widthMm: 610
};

const inkStock = {
  id: 'INVT-INK-1',
  itemCode: 'INK-RED-1',
  itemName: 'Red process ink',
  category: 'Printing Inks'
};

test('film substrate categories hide Make', () => {
  for (const category of ['Film Substrates', 'Film', 'Lamination Films', ' film substrates ']) {
    assert.equal(
      isFilmSubstrateLine({ itemDesc: 'PET-650-12', category, make: 'Local Vendor', hsnCode: '3920' }),
      true,
      category
    );
  }
});

test('inks, adhesives, consumables, and other categories keep Make', () => {
  for (const category of [
    'Printing Inks',
    'Inks',
    'Adhesives',
    'Adhesives & Hardener',
    'Consumables & Spares',
    'Chemicals & Solvents',
    'Boiler Pellets / Fuel',
    'Rotogravure Cylinders',
    'Tapes & Consumables'
  ]) {
    assert.equal(
      isFilmSubstrateLine({
        itemDesc: 'Sample',
        category,
        make: 'Manish packaging',
        hsnCode: '3920',
        filmType: 'PET',
        micron: 12
      }),
      false,
      category
    );
  }
});

test('a line with no category is resolved from inventory by item id or product code', () => {
  const inventory = [filmStock, inkStock];
  assert.equal(
    isFilmSubstrateLine({ itemId: 'INVT-0152', make: 'Local Vendor' }, inventory),
    true
  );
  assert.equal(
    isFilmSubstrateLine({ itemCode: 'INK-RED-1', make: 'Siegwerk', hsnCode: '3920' }, inventory),
    false
  );
  assert.equal(
    isFilmSubstrateLine({ itemId: 'missing', make: 'Someone' }, inventory),
    false
  );
});

test('saved lines without a category fall back to film type, micron, or HSN 3920', () => {
  assert.equal(isFilmSubstrateLine({ filmType: 'PET', make: 'Local Vendor' }), true);
  assert.equal(isFilmSubstrateLine({ filmType: 'Metalised BOPP', make: 'Manish packaging' }), true);
  assert.equal(isFilmSubstrateLine({ filmType: 'METBOPP', make: 'Local Vendor' }), true);
  assert.equal(isFilmSubstrateLine({ micron: 12, make: 'Local Vendor' }), true);
  assert.equal(isFilmSubstrateLine({ micron: '-', make: 'Local Vendor' }), false);
  assert.equal(isFilmSubstrateLine({ hsnCode: '3920', itemDesc: 'METBOPP-610-18', make: 'Local Vendor' }), true);
  assert.equal(isFilmSubstrateLine({ hsnCode: '39201090', make: 'Local Vendor' }), true);
  assert.equal(isFilmSubstrateLine({ hsnCode: '3215', make: 'Siegwerk', itemDesc: 'Cyan ink' }), false);
  assert.equal(isFilmSubstrateLine({ filmType: 'Liquid Inks', micron: '-', make: 'Siegwerk' }), false);
  assert.equal(isFilmSubstrateLine({ filmType: 'Solvent-less Adhesive', make: 'Henkel' }), false);
  assert.equal(isFilmSubstrateLine({ make: 'Local Vendor' }), false);
  assert.equal(isFilmSubstrateLine(null), false);
});

test('a film category stamped onto a non-film HSN line with no film spec is not film', () => {
  assert.equal(
    isFilmSubstrateLine({
      category: 'Film Substrates',
      itemId: 'INK-CYAN',
      itemDesc: 'Cyan (PU) - Solid Content: 35%',
      make: 'Siegwerk',
      hsnCode: '3215'
    }),
    false
  );
  assert.equal(
    isFilmSubstrateLine({
      category: 'Film Substrates',
      itemDesc: 'PET-650-12',
      make: 'QA Film Vendor',
      hsnCode: '3920'
    }),
    true
  );
});

test('known film types follow the substrate master, not the generic density fallback', () => {
  assert.equal(filmTypeHasKnownDensity('PET'), true);
  assert.equal(filmTypeHasKnownDensity('METBOPP'), true);
  assert.equal(filmTypeHasKnownDensity('Natural LD GP Film'), true);
  assert.equal(filmTypeHasKnownDensity('Liquid Inks'), false);
  assert.equal(filmTypeHasKnownDensity(''), false);
  assert.equal(filmTypeHasKnownDensity('competitor part'), false);
});

test('PurchaseOrderPDF gates the Make line with isFilmSubstrateLine and keeps the column header', () => {
  const content = fs.readFileSync(path.resolve(__dirname, '../src/components/PurchaseOrderPDF.jsx'), 'utf8');
  assert.match(content, /Item Description & Make/);
  assert.match(content, /isFilmSubstrateLine\(item,\s*inventory\)/);
  assert.match(content, /Make: \{item\.make\}/);
  const makeGate = content.slice(content.indexOf('isFilmSubstrateLine(item, inventory)'));
  assert.match(makeGate, /Make: \{item\.make\}/);
});
