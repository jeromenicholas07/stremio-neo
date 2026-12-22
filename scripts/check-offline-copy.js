// Checks that every file the service worker keeps for offline use is really in
// the folder that gets published. It installs all of them or none: one missing
// file means no offline copy at all, and nothing else shows it.
//
//   node scripts/check-offline-copy.js <build folder> [<published folder>]
//
// The second folder is where the files must be, when that isn't the build
// itself (the gh-pages checkout).

const fs = require('fs');
const path = require('path');

function listedFiles(serviceWorker) {
    const urls = Array.from(serviceWorker.matchAll(/['"]?url['"]?:\s*['"]([^'"]+)['"]/g), ([, url]) => url);
    // The site's folder, which every address starts with.
    const page = urls.find((url) => /(?:^|\/)index\.html$/.test(url)) || '';
    const publicPath = page.replace(/index\.html$/, '');
    return urls.map((url) => (url.startsWith(publicPath) ? url.slice(publicPath.length) : url));
}

function check(buildFolder, publishedFolder) {
    const serviceWorker = fs.readFileSync(path.join(buildFolder, 'service-worker.js'), 'utf8');
    const files = listedFiles(serviceWorker);
    const problems = [];
    if (!files.includes('index.html')) problems.push('index.html is not in the list');
    if (!files.some((file) => /\/scripts\/main\.js$/.test(file))) problems.push('the main script is not in the list');
    if (!files.some((file) => /\.wasm$/.test(file))) problems.push('Stremio\'s core is not in the list');
    files.forEach((file) => {
        if (!fs.existsSync(path.join(publishedFolder, file))) problems.push(`missing: ${file}`);
    });
    return { files, problems };
}

if (require.main === module) {
    const [buildFolder, publishedFolder = buildFolder] = process.argv.slice(2);
    if (!buildFolder) {
        console.error('Usage: node scripts/check-offline-copy.js <build folder> [<published folder>]');
        process.exit(2);
    }
    const { files, problems } = check(buildFolder, publishedFolder);
    if (problems.length > 0) {
        console.error(`ERROR: Neo's offline copy wouldn't install:\n  ${problems.join('\n  ')}`);
        process.exit(1);
    }
    console.warn(`OK: all ${files.length} files of the offline copy are there`);
}

module.exports = { listedFiles, check };
