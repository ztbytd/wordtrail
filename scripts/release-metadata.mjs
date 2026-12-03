import {isDeepStrictEqual} from 'node:util';
import {lessonsFor} from '../shared/core.mjs';

// Derive the public release counts from the same complete catalog shipped to
// the backend. Per-book counts cannot be represented by one scalar once books
// contain different numbers of senses.
export function catalogStats(catalog){
 const roots=ids=>new Set(ids.map(id=>catalog.words[id]?.entryId||id));
 const idsOf=book=>[...new Set(book.units.flatMap(unit=>unit.words))];
 const phrases=ids=>roots(ids.filter(id=>catalog.words[id]?.kind==='phrase'||/\s/.test(catalog.words[id]?.word||''))).size;
 return {
  books:catalog.books.length,
  // Retained for release consumers written before separate lexical metrics.
  wordsPerBook:Object.fromEntries(catalog.books.map(book=>[book.id,new Set(book.units.flatMap(unit=>unit.words)).size])),
  lexemesPerBook:Object.fromEntries(catalog.books.map(book=>[book.id,roots(idsOf(book)).size])),
  sensesPerBook:Object.fromEntries(catalog.books.map(book=>[book.id,idsOf(book).length])),
  phrasesPerBook:Object.fromEntries(catalog.books.map(book=>[book.id,phrases(idsOf(book))])),
  uniqueLexemes:roots(Object.keys(catalog.words)).size,
  uniqueSenses:Object.keys(catalog.words).length,
  contexts:Object.values(catalog.words).reduce((total,word)=>total+word.contexts.length,0),
  lessons:catalog.books.reduce((total,book)=>total+lessonsFor(book).length,0),
  contentVersion:catalog.contentVersion
 };
}

export function assertCatalogStats(release,catalog){
 for(const [field,expected] of Object.entries(catalogStats(catalog))){
  if(!isDeepStrictEqual(release[field],expected))throw new Error('Release catalog metadata mismatch: '+field);
 }
}
