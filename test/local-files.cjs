// Run with node test/local-files.cjs. Uses an isolated Electron profile and generated fixtures only.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')

if (process.platform !== 'win32') {
  console.log('SKIP Windows local file preview test requires Windows')
} else if (!process.versions.electron) {
  const root = path.resolve(__dirname, '..')
  const dir = fs.mkdtempSync(path.join(root, '.local-test-'))
  try {
    require('esbuild').buildSync({
      entryPoints: [path.join(root, 'src/main/local-files.ts')],
      bundle: true,
      minify: true,
      target: 'node24',
      outfile: path.join(dir, 'preview.cjs'),
      platform: 'node',
      external: ['electron'],
    })
    const run = spawnSync(require('electron'), [__filename, dir, '--user-data-dir=' + dir], {
      stdio: 'inherit',
      timeout: 60000,
    })
    if (run.error) throw run.error
    assert.equal(run.status, 0)
    assert.ok(fs.existsSync(path.join(dir, 'passed')), 'Electron stopped before the checks completed')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  }
} else {
  const { app, BrowserWindow, dialog, nativeImage } = require('electron')
  const [, , dir] = process.argv
  assert.equal(path.dirname(dir), path.resolve(__dirname, '..'))
  assert.match(path.basename(dir), /^\.local-test-[a-zA-Z0-9]+$/)
  app.setPath('userData', dir)
  app.setPath('sessionData', dir)
  app.disableHardwareAcceleration()
  const fixture = (name, content) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, content)
    return file
  }
  async function until(f, label) {
    for (let i = 0; i < 100; i++) {
      if (await f()) return
      await wait(50)
    }
    throw Error('Timeout waiting for ' + label)
  }
  app
    .whenReady()
    .then(async () => {
      const { isLocalInput, openLocalFile } = require(path.join(dir, 'preview.cjs'))
      const parent = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
      const preview = async (file) => {
        const previous = BrowserWindow.getAllWindows()
        assert.ok(await openLocalFile(parent, file, true))
        const view = BrowserWindow.getAllWindows().find((win) => !previous.includes(win))
        assert.equal(view.getParentWindow(), parent)
        assert.notEqual(view.webContents.session, parent.webContents.session)
        assert.equal(view.webContents.session.isPersistent(), false)
        assert.match(view.webContents.getURL(), /^https:\/\/[a-f0-9-]+\.invalid\/(preview|document\.pdf)$/)
        return view
      }
      const check = (win, code) => win.webContents.executeJavaScriptInIsolatedWorld(811, [{ code }])
      const sample = '\nЛокальный файл <script>test()</script> & "текст"'
      const txt = fixture('пример с пробелом#1.txt', sample)
      const fileUrl = pathToFileURL(txt).href
      for (const value of [
        txt,
        '"' + txt + '"',
        fileUrl,
        "'" + fileUrl + "'",
        ' FILE:///C:/a.txt ',
        'D:/test',
        '\\\\host\\share',
      ])
        assert.equal(isLocalInput(value), true)
      for (const value of [
        'github.com',
        'https://example.invalid',
        'localhost:8080',
        'a search',
        'рядом файл',
        'file.txt',
      ])
        assert.equal(isLocalInput(value), false)
      const junction = path.join(dir, 'junction')
      const subdir = path.join(dir, 'subdir')
      fs.mkdirSync(subdir)
      fixture('subdir/demo.txt', 'child')
      fs.symlinkSync(subdir, junction, 'junction')
      fs.mkdirSync(path.join(dir, 'folder.txt'))
      for (const file of [
        '',
        'relative.txt',
        'D:relative.txt',
        '\\\\host\\share\\test.txt',
        '\\\\?\\' + txt,
        '\\\\.\\nul.txt',
        'file://host/share/demo.txt',
        'file://localhost/' + txt,
        'file:////host/share/demo.txt',
        fileUrl + '?x',
        fileUrl + '#x',
        fileUrl + '%3Astream.txt',
        txt + ':stream.txt',
        path.join(dir, 'NUL.txt'),
        path.join(dir, 'COM¹.txt'),
        path.join(dir, 'archive.asar', 'item.txt'),
        path.join(junction, 'demo.txt'),
        path.join(dir, 'folder.txt'),
        path.join(dir, 'missing.txt'),
        fixture('test.exe', 'unrecognized'),
        fixture('bad.pdf', 'no PDF here'),
        fixture('big.txt', Buffer.alloc(8 * 1024 * 1024 + 1)),
      ]) {
        await assert.rejects(openLocalFile(parent, file, true), (e) => !e.message.includes(dir))
        assert.equal(BrowserWindow.getAllWindows().length, 1)
      }
      console.log('PASS local input detection, path validation, unsupported files and size limit')
      const pick = dialog.showOpenDialog
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
      assert.equal(await openLocalFile(parent), false)
      dialog.showOpenDialog = async (owner, options) => {
        assert.equal(owner, parent)
        assert.ok(options.properties.includes('dontAddToRecent'))
        return { canceled: false, filePaths: [txt] }
      }
      const text = await preview()
      dialog.showOpenDialog = pick
      assert.equal(await check(text, 'document.querySelector("pre").textContent'), sample)
      assert.equal(
        await check(text, 'typeof require + "/" + typeof process + "/" + typeof window.vela'),
        'undefined/undefined/undefined',
      )
      const second = await preview('"' + fileUrl + '"')
      assert.equal(await check(second, 'document.querySelector("pre").textContent'), sample)
      assert.notEqual(second.webContents.session, text.webContents.session)
      text.destroy()
      second.destroy()
      console.log('PASS isolated text windows, chooser, percent-encoded local URL and plain text rendering')
      let hits = 0
      const server = http.createServer((_req, res) => {
        hits++
        res.end('unexpected')
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const remote = 'http://127.0.0.1:' + server.address().port + '/resource'
      const png = nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }).toPNG()
      const image = fixture('neighbor.png', png)
      const html = fixture(
        'page.html',
        '<!doctype html><html><head><meta http-equiv="refresh" content="0;URL=' +
          remote +
          '">' +
          '<link rel="stylesheet" href="' +
          remote +
          '"><style>h1{color:rgb(8, 9, 10);background:url(' +
          remote +
          ')}</style></head>' +
          '<body onload="document.body.dataset.ran=1"><h1>Пример</h1><script>document.body.dataset.ran=1</script>' +
          '<a href="' +
          remote +
          '">offline</a><img src="' +
          remote +
          '"><img src="neighbor.png"><img src="' +
          pathToFileURL(image).href +
          '">' +
          '<img src="data:image/png;base64,' +
          png.toString('base64') +
          '"><iframe src="' +
          remote +
          '"></iframe>' +
          '<form action="' +
          remote +
          '"><input type="file"></form></body></html>',
      )
      const page = await preview('"' + html + '"')
      await until(() => check(page, 'document.images[3]?.naturalWidth === 2'), 'inert HTML with embedded PNG')
      assert.deepEqual(
        await check(
          page,
          '[document.querySelector("h1").textContent, getComputedStyle(document.querySelector("h1")).color, document.querySelectorAll("script,iframe,form,input,link,[onload],[href]").length, document.body.dataset.ran || "", ...Array.from(document.images, img => img.naturalWidth)]',
        ),
        ['Пример', 'rgb(8, 9, 10)', 0, '', 0, 0, 0, 2],
      )
      await wait(150)
      assert.equal(hits, 0)
      assert.equal(BrowserWindow.getAllWindows().length, 2)
      page.destroy()
      server.close()
      console.log('PASS static HTML formatting, no active content, adjacent files or loopback requests')
      const photo = await preview(image)
      await until(() => check(photo, 'document.images[0]?.naturalWidth === 2'), 'PNG')
      photo.destroy()
      await assert.rejects(openLocalFile(parent, fixture('bad.png', 'broken image'), true), /image/)
      assert.equal(BrowserWindow.getAllWindows().length, 1)
      const wav = Buffer.alloc(44 + 16000, 128)
      wav.write('RIFF')
      wav.writeUInt32LE(wav.length - 8, 4)
      wav.write('WAVEfmt ', 8)
      wav.writeUInt32LE(16, 16)
      wav.writeUInt16LE(1, 20)
      wav.writeUInt16LE(1, 22)
      wav.writeUInt32LE(8000, 24)
      wav.writeUInt32LE(8000, 28)
      wav.writeUInt16LE(1, 32)
      wav.writeUInt16LE(8, 34)
      wav.write('data', 36)
      wav.writeUInt32LE(wav.length - 44, 40)
      const audio = await preview(fixture('audio.wav', wav))
      await until(() => check(audio, 'document.querySelector("audio").duration === 2'), 'WAV metadata')
      const media = new URL('/asset', audio.webContents.getURL()).href
      const bytes = await audio.webContents.session.fetch(media, { headers: { Range: 'bytes=8-11' } })
      assert.equal(bytes.status, 206)
      assert.equal(await bytes.text(), 'WAVE')
      const rejected = await audio.webContents.session.fetch(media, { headers: { Range: 'bytes=999999-' } })
      assert.equal(rejected.status, 416)
      await assert.rejects(audio.webContents.session.fetch(media + '/neighbor.png'))
      audio.destroy()
      console.log('PASS image decoding, audio metadata and isolated byte-range requests')
      await parent.loadURL('data:text/html,<html><body></body></html>')
      const synthetic = await parent.webContents.executeJavaScript(`(async () => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 16
        const stream = canvas.captureStream(10)
        const recorder = new MediaRecorder(stream, { mimeType:'video/webm;codecs=vp8' })
        const chunks = []
        recorder.ondataavailable = event => chunks.push(event.data)
        const stopped = new Promise(resolve => { recorder.onstop = resolve })
        recorder.start()
        const context = canvas.getContext('2d')
        for (const color of ['red','green','blue']) {
          context.fillStyle=color
          context.fillRect(0,0,16,16)
          await new Promise(resolve => setTimeout(resolve,125))
        }
        recorder.stop()
        await stopped
        stream.getTracks().forEach(track => track.stop())
        return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
      })()`)
      const video = await preview(fixture('video.webm', Buffer.from(synthetic)))
      await until(() => check(video, 'document.querySelector("video").videoWidth===16'), 'WebM metadata')
      video.destroy()
      console.log('PASS locally generated WebM video')
      let pdf = '%PDF-1.4\n'
      let xref = 'xref\n0 4\n0000000000 65535 f \n'
      for (const [i, body] of [
        '<</Type /Catalog /Pages 2 0 R>>',
        '<</Type /Pages /Kids [3 0 R] /Count 1>>',
        '<</Type /Page /Parent 2 0 R /MediaBox [0 0 320 480]>>',
      ].entries()) {
        xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
        pdf += i + 1 + ' 0 obj\n' + body + '\nendobj\n'
      }
      pdf += xref + 'trailer\n<</Size 4 /Root 1 0 R>>\nstartxref\n' + pdf.length + '\n%%EOF\n'
      const document = await preview(fixture('document.pdf', pdf))
      assert.equal(await check(document, 'document.contentType'), 'application/pdf')
      await until(async () => {
        const frame = document.webContents.mainFrame.framesInSubtree.find((f) =>
          f.url.startsWith('chrome-extension://'),
        )
        if (!frame) return false
        return frame
          .executeJavaScript(
            'document.querySelector("pdf-viewer")?.shadowRoot?.querySelector("#toolbar")?.docLength === 1',
          )
          .catch(() => false)
      }, 'one page rendered by the Chromium PDF viewer')
      parent.destroy()
      await until(() => document.isDestroyed(), 'preview to close with parent')
      assert.equal(await openLocalFile(parent, txt), false)
      console.log('PASS native Chromium PDF viewer and preview lifetime')
      fixture('passed', 'ok')
      app.exit(0)
    })
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
}
