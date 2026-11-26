// Catalog shards as the build serves them (T11), for tests that run the real
// client: the page's embedded index plus a handler for shard requests.
import {catalog} from '../scripts/validate-content.mjs';
import {shardCatalog} from '../scripts/catalog-shards.mjs';

export function catalogFiles(c=catalog()){return shardCatalog(c);}

// Returns a Response for a catalog file URL (with or without a base path), or
// null for any other URL.
export function catalogResponder(files){
 return url=>{
  const path=new URL(url,'https://wordtrail.test').pathname,at=path.indexOf('/catalog/');
  if(at<0)return null;
  const body=files[path.slice(at+1)];
  return body===undefined?new Response('Not found',{status:404}):new Response(body,{headers:{'content-type':'application/json; charset=utf-8'}});
 };
}
