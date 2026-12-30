# SOP — Cycle Counter

**Role:** Cycle counter  **Login profile:** *Cycle counter — cycle counts only*  **Pages:** Cycle counts, Testing Suite, User guide  **Functions:** none beyond reading

This procedure is for the person who counts a handful of bins every day as part of the
cycle program: the gun in the morning, the Cycle counts page to see what is done and what
is left. Building the program, uploading its lists and reading the variances are the
warehouse-jobs and inventory-control procedures.

## Contents

- [1 — What a cycle count is](#1--what-a-cycle-count-is)
- [2 — The morning: sign on and count the list](#2--the-morning-sign-on-and-count-the-list)
- [3 — Counting a bin properly](#3--counting-a-bin-properly)
- [4 — The Cycle counts page](#4--the-cycle-counts-page)
- [5 — Practicing](#5--practicing)
- [6 — When something goes wrong](#6--when-something-goes-wrong)

## 1 — What a cycle count is

Instead of stopping the warehouse, the office sends out a list of bins and you count them,
blind: the gun names the bin, never what is in it. Each bin you count is *the* count
for that bin: what you find is what the system is compared with. There is no second opinion
unless the office raises a second count. Count as if the auditor were behind you.

## 2 — The morning: sign on and count the list

1. Pick the gun up; open the app from the home-screen icon. The sign-on screen names the
   scanner.
2. Tap **Cycle count** at the top. If it is not offered, no list has been sent out, or the office
   has the job switched off for count day; ask.
3. **Scan your clock-in number** (type it and press Enter if the barcode will not scan). Just
   you: a cycle count is one person with a gun, no team number.
4. **Sign on & load list**. The gun downloads the bin list once and then works with or without
   signal.
5. **My list** shows the bins sent out to you; **Start counting the list** takes you to the
   first. Several people can be on the same list: each takes their own bins, and a bin
   somebody else has taken is not offered to you. A list made *for* you is yours alone.
   When several groups count at once, the office may **split** the list: your gun then shows
   only your share — a block of aisles of your own. When you finish it, tell the office; they
   can share out what is left and your gun picks up more bins by itself.
   If you are on a team, only the person the office marked **Signs in** (Cycle counts → Teams)
   scans their clock-in number on the team's gun.
6. Work the list. When it is empty, **Sign off this scanner** and put the gun back on charge.

## 3 — Counting a bin properly

The gun walks you through each bin, always in the same order:

1. **Go to the bin and scan its label.** The gun names it — *Go to F01A001 — scan the BIN* —
   and refuses any other bin.
2. **Scan a pallet, type its quantity** (big numbers twice; the lot and expiry only if the gun
   asks). The gun stays in the bin: *Scan the NEXT PALLET in F01A001*. Do every pallet.
3. **Next bin** when every pallet in it is counted. That is what tells the office the bin is
   counted, and it is what moves you on. The button says how many pallets you counted there.
   The top of the screen says how far along the list is — *3 of 12 done* — and **List
   finished** when the last bin is done.

- **No signal?** Keep counting. The gun has the list it loaded and says *No signal*; your
  counts go up by themselves when you are back in range.
- **Wrong pallet or quantity?** **Undo**, under the message, right after the line is saved —
  for half a minute, or until the next scan. After that, History.

- A bin with nothing in it is **EMPTY**: scan the bin, then **Bin is EMPTY** and Yes. Never
  skip it — *Next bin* on a bin with nothing recorded will not move on.
- A pallet with no readable label: tap **Counting it as a pallet with no label**; it is
  recorded under the bin and the bin goes on the relabel list. If the number is printed
  and readable, type it instead.
- Any pallet ID is taken: the gun does not ask whether a pallet is on a list. Count what is
  there; the office compares it afterwards.
- A pallet that was on the **Not in Location** list: the gun says *found!* when you scan it.
  Count it as normal; the office is told where it turned up.
- **Bins still open** (on My list, or under **More** while counting): every bin on your list not
  done yet — the next one, any with pallets counted already, and the ones left for someone else.
  Tap a bin to count it now. It works with no signal too.
- Cannot reach the bin: **Leave for someone else** — it goes back on the list for the next
  counter (on a list made for you alone it stays yours; tell the office). Something broken,
  somebody hurt:
  **SOS** and the reason.

The gun never shows what the system thinks is in the bin. That is deliberate.

## 4 — The Cycle counts page

Sign in on a computer with your login. The sidebar shows **Cycle counts**, the **Testing
Suite** and the **User guide**, and nothing else.

- **Lists**: the lists sent out, how far each has got, and who counted it.
- **Still open**: the bins sent out and not yet counted.
- **Results**: what each list found, pallet by pallet.

Making the lists is the office's job (the warehouse-jobs procedure).

## 5 — Practicing

**Testing Suite** in the sidebar puts the real scanner app in a frame with a sheet of test
data beside it; clicking a value "scans" it. *What to practice → Cycle count* sets up a
practice cycle count with a five-bin list: a plain bin, two pallets, an empty bin, a short
pallet, one whose pallet has gone. Nothing you do there touches a real count. Spend twenty
minutes on it before your first morning.

## 6 — When something goes wrong

| What you see | What it means | What to do |
|---|---|---|
| Cycle count is not offered at sign-on | No list sent out, or the job is switched off for count day | Ask the office |
| Gun: *This cycle count is for bin …* | You scanned a different bin | Go to the bin the gun names and scan its label |
| Gun: *Nothing counted in … yet* when you tap Next bin | The bin has no pallet and is not marked empty | Scan the bin, then each pallet — or Bin is EMPTY, or Leave for someone else |
| Gun: *Offline and no list cached for this session* | The gun has never downloaded this count | Carry it into Wi-Fi once and sign on again |
| Gun shows OFFLINE with a number | Your lines are queued in a dead spot | Nothing; they upload with signal. Do not clear the app |
| *Not signed on — see a supervisor* | Your clock-in number is not on the crew list | See a supervisor; they add you under Teams & crew → Employees and you sign on again |
| A keypad covers the screen | The Keyboard button was left on | Tap Keyboard again |
| A scan does nothing | The scanner is not sending ENTER | Tell the office: DataWedge needs setting on that gun |
| Gun: *Bin done — nothing more here* did not move on | Something in the bin is still waiting | Finish the pallet on screen first |
| Gun: *That is a very large quantity* | Out of the ordinary | Type it again if it is right |
| A message from the office appears on the gun | The office sent it to every scanner, or to you by name | Read it and tap **Got it** — the office sees that you read it |
| You do not know what a message means | — | Paste it into **User guide → Ask the guide** |
