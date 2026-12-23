<!-- Written from zenius's sources by sdk/scripts/write-references.ts: change those, then run it. -->

# Files

## In a script

page.screenshot({ path }), page.fetch()'s saveAs and download.saveAs() write the file the path names; page.setInputFiles() and fileChooser.setFiles() read the files their paths name and send the bytes. The CLI reads and writes these files, never Zen.

- The working folder, ~/zenius-files unless the install set another, is where a relative path lands, and where a finished download is: download.path() returns its path there, and it stays after the script ends. The files a run wrote there are listed after its output under [zenius:files].
- The plain CLI runs a script with the user's own access to files.
- The sandboxed CLI (zenius --version ends in sandboxed) keeps a script to a few folders. A script writes only to the working folder, process.env.ZENIUS_WORKING_DIR, and its temporary folder, never the folder it started in. A script reads files to upload only in the working folder, the folder it started in, its temporary folder and the folder the install lets scripts read (install-cli.sh --read-dir, such as ~/Downloads; process.env.ZENIUS_READ_DIR), and a link that leads outside them is refused too.
- An upload sends at most 50 MB in all. A folder's path uploads that one folder alone, at most 1,000 files.

### ZEN_PATH_NOT_ALLOWED

In the sandboxed CLI, a write outside the working folder and the temporary folder, or an upload of a file outside the working folder, the folder the command started in, the temporary folder and the folder the install lets scripts read (install-cli.sh --read-dir, such as ~/Downloads), or of a link to one. In either CLI, a working folder zenius can't use: one it can't make, or a config file that doesn't name it as the installer writes it.

Next: Give screenshot() and saveAs() a relative path, which lands in the working folder. For an upload, ask the user to copy the file into the working folder, or into the folder the message names that scripts may read. When the message is about the working folder itself, ask the user to run the installer again with --working-dir <folder>.

## Through the MCP tools

The one-step MCP tools read and write no files: they offer no upload, and look_at_page returns its image to you and writes none. A file a page downloads in the task lands in the working folder, and a later result says where, under which name, or why it failed. wait with downloads: true waits for the downloads still running, and finish refuses while one runs, since the task's end would cancel it, unless cancel_downloads is true.

The script tool, which only a server under the sandboxed launcher offers, runs a script with the launcher's folders:

- In Zen's agent sidebar (zenius mcp --sidebar): the working folder, to read, write and delete, and the script's own temporary folder, its TMPDIR, which goes when its call ends. No other folder: a script starts in the working folder, and keeps a screenshot, a file for the user that you never see, by saving it there.
- In a terminal: the folders its zenius nodejs gets from the same folder.
- Its result lists the files it read, wrote, deleted and uploaded, as far as the server saw.

## Attachments in Zen's agent sidebar

The files the user attaches to a Work task's questions come to the agent as content, each with its name: an image to see, or a PDF's or text file's text. They aren't files a script reads, and no folder of the script's holds them.

- A script uploads one by its name, as the question gives it: page.setInputFiles(selector, { attachment: "cv.pdf" }), or a list of names; fileChooser.setFiles({ attachment: "cv.pdf" }) for a file chooser. The sidebar asks the user with a card that names the files and the page's site, and the original files go into the page only after the user's click on Upload. Nothing else uploads them, and one click allows one upload.
- The call waits for the click for at most its timeout, 30 s by default, and never past the script's limit less 5 s. Then it returns { uploaded }, or fails with ZEN_UPLOAD_REFUSED (error.reason: declined when the user said Don't upload), or with ZEN_UPLOAD_PENDING while the card stays open: end the script and call wait with upload: true, or in a script task.waitForUpload(), for the user's answer. At their click zenius puts the files in itself, whether or not a call waits.
- A page where your own code ran (page.evaluate, page.waitForFunction) takes no attachment until it loads again: ZEN_UPLOAD_REFUSED, reason page_code. Upload before you run code there.
- Only this task's attachments upload, while it runs: they go when the task ends. ZEN_ATTACHMENT_NOT_FOUND lists the names the task has. Any other file goes through the working folder: ask the user to save it there.
