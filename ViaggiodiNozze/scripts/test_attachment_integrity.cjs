const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const vm=require('node:vm');
const {jsPDF}=require('jspdf');
const source=fs.readFileSync(path.join(__dirname,'../src/utils/fileAttachment.ts'),'utf8');
const exportsObject={};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:exportsObject,atob,URL,Blob,console});
const {attachmentAvailability}=exportsObject;
assert.equal(attachmentAvailability('data:image/png;base64,AAAA'),'missing','arbitrary bytes are not a saved image');
assert.equal(attachmentAvailability('data:image/jpeg;base64,/9j/AA=='),'missing','truncated JPEG is not a saved image');
assert.equal(attachmentAvailability('data:image/gif;base64,AAAA'),'missing');
console.log('PASS malformed embedded images do not count as offline');
const fixtures={
 png:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOUyOthYGBgYmBgYGBgAAAMjgEW4JuSeQAAAABJRU5ErkJggg==',
 gif:'R0lGODdhAgACAIEAABhujAAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7',
 bmp:'Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAADEDgAAxA4AAAAAAAAAAAAAjG4YjG4YAACMbhiMbhgAAA==',
 tiff:'SUkqAAgAAAAKAAABBAABAAAAAgAAAAEBBAABAAAAAgAAAAIBAwADAAAAhgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAABEBBAABAAAAjAAAABUBAwABAAAAAwAAABYBBAABAAAAAgAAABcBBAABAAAADAAAABwBAwABAAAAAQAAAAAAAAAIAAgACAAYbowYbowYbowYbow=',
 webp:'UklGRjgAAABXRUJQVlA4ICwAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8JtD/wPy6cMeH/zsGxLteAAAAA==',
 avif:'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAKQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAgAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAMW1kYXQSAAoIGAA2iAhoNCAyGxTHh4ZlAgggnlAAAABIWtlc1jFy+IpT2vmrmA=='
};
for(const [kind,data] of Object.entries(fixtures)){
 assert.equal(attachmentAvailability('data:image/'+kind+';base64,'+data),'offline',kind+' valid original must remain available');
 if(['png','gif','bmp','webp'].includes(kind))assert.equal(attachmentAvailability('data:image/'+kind+';base64,'+data.slice(0,-16)),'missing',kind+' truncated file');
}
const pdf=new jsPDF();pdf.text('Synthetic boarding pass',20,20);const data=Buffer.from(pdf.output('arraybuffer'));
assert.equal(attachmentAvailability('data:application/pdf;base64,'+data.toString('base64')),'offline');
assert.equal(attachmentAvailability('data:application/pdf;base64,'+data.subarray(0,200).toString('base64')),'missing');
assert.equal(attachmentAvailability('https://example.test/ticket'),'online');
assert.equal(attachmentAvailability('javascript:alert(1)'),'missing');
assert.equal(attachmentAvailability('data:text/html;base64,PGgxPng8L2gxPg=='),'missing');
assert.equal(exportsObject.openAttachmentInNewTab('javascript:alert(1)'),false);
console.log('PASS valid PNG/GIF/BMP/TIFF/WebP/AVIF/PDF kept, truncated files and unsafe links rejected');
