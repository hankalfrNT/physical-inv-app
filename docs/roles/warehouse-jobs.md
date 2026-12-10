# SOP — Warehouse Jobs

**Role:** Warehouse jobs (front bins, moves, Not in Location, the cycle program)  **Login profile:** *Warehouse jobs — front bins, Not in Location, cycle counts*  **Pages:** Front bins, Not in Location, Cycle counts, Testing Suite, User guide  **Functions:** Downloads and printouts

This procedure is for the day-to-day warehouse jobs the app carries between the big counts:
putting front pallets back where they belong, finding the pallets the system has lost, and
running the daily cycle count. It covers the office page for each and the matching job on the
scanner. The physical count itself is the count supervisor's and inventory control's.

## Contents

- [1 — The three jobs, and where they live](#1--the-three-jobs-and-where-they-live)
- [2 — Front bins: the list and the move list](#2--front-bins-the-list-and-the-move-list)
- [3 — Moving pallets: the desk, on the page and on the gun](#3--moving-pallets-the-desk-on-the-page-and-on-the-gun)
- [4 — Not in Location: the list](#4--not-in-location-the-list)
- [5 — Finding pallets: the desk, on the page and on the gun](#5--finding-pallets-the-desk-on-the-page-and-on-the-gun)
- [6 — The cycle program, day to day](#6--the-cycle-program-day-to-day)
- [7 — The pallet system under the desks](#7--the-pallet-system-under-the-desks)
- [8 — When something goes wrong](#8--when-something-goes-wrong)

## 1 — The three jobs, and where they live

| Job | Office page | On the scanner, at sign-on | Needs |
|---|---|---|---|
| Put front pallets back | **Front bins** | **Front2Back** | a move list, built or uploaded |
| Find the system's lost pallets | **Not in Location** | **Not in Location** | pallets on the list |
| Count a list of bins, blind | **Cycle counts** | **Cycle count** | the year's cycle program with a list sent out |

All three scanner jobs are **one person with a gun**: scan your clock-in number, no team
number, no count to pick. An admin can switch any of them off for the scanners under
*Settings → Scanners → Jobs on the scanners*; during a wall-to-wall they usually are.

## 2 — Front bins: the list and the move list

**Front bins → Front-placed bins** lists the bins on the aisle face of the racking, filtered
by zone, aisle or level, with a download. Which face a bin is on comes from the bin list's
description or the site drawing.

**Front bins → Pallets to move back** is the move list: every pallet the report puts in a
front bin with an **empty bin behind it**. Two ways to fill it:

- **Build** it from the newest count's report: the app pairs each front pallet with the empty
  bin behind, and leaves alone any front pallet with something behind it;
- **Upload** one: *Pallet, From bin, To bin*. A bin not on the count is refused, naming the
  row.

The list shows each move's state (open, moved, skipped with its reason), the summary by
aisle, and downloads as a CSV. A move that is done updates the report, so the next count
expects the pallet where it now is.

## 3 — Moving pallets: the desk, on the page and on the gun

The same desk in both places: the pallet, the bin it is in, the bin it goes to, **‹ ›** through
the list, and the **pallet system** framed underneath so the move is booked there and ticked
off here.

**On the page** (*Front bins → Move desk*): for whoever works from the pallet system rather
than the floor. **Mark moved** when it is booked; **Skip** with a reason. The frame is the size
of a Zebra's screen; **Full width** opens it out and the choice is kept on that computer.

**On the gun** (*Front2Back* at sign-on, Clock in Number only):

1. **Pick the aisle**; each shows how many pallets are waiting.
2. The desk opens on the first pallet: the pallet, **from** and **to**, **‹ ›** through the
   aisle, and the pallet system framed underneath. The gun shows the system's screen, never
   its address.
   Nothing is scanned in the app: the move is booked, and scanned, in that screen.
3. Move it, book it, tap **Moved — next**. When the aisle is finished the gun says so and goes
   back to the aisle list; **Aisles** goes back any time.
4. A pallet that cannot be moved is left with **›**; skip it from *Front bins → Pallets to move
   back* with the reason.
5. Ticks made in a dead spot queue on the gun and upload with signal.

A pallet on the **Not in Location** list that is scanned while moving is marked found on the
spot.

## 4 — Not in Location: the list

**Not in Location** is the site's list of pallets that are not where the ERP says. It is not
tied to a count; it carries over until a pallet turns up or is closed.

- **Upload** a list (CSV or Excel: *Pallet, Item, Description, Qty, Lot, Last known location,
  Note*) or **Add** one by hand. A re-upload keeps what it already knew and updates the rest.
- The app watches: **the moment any scanner scans one of these pallets**, on any count or
  move, it is marked **found** with the bin, the team or Clock in Number, the scanner and the time, and
  the counter is told on the gun.
- **Found in…** marks one found by hand; **Close** writes one off with what happened
  (written off, shipped, never existed); **Back on the list** reopens either.
- The **Missing / Found / Closed / All** views, the search box and **Download (CSV)** read
  the list; the summary tiles count it.

## 5 — Finding pallets: the desk, on the page and on the gun

**On the page** (*Not in Location → Find desk*, at the bottom): the next missing pallet, what
it is and where it was last seen, **‹ ›** through the list, the pallet system framed under it.
Type the bin and press **Found** when it turns up; **Close** writes one off. **Full width**
opens the frame out.

**On the gun** (*Not in Location* at sign-on, Clock in Number only), offered while the list has anything
on it:

1. **Pick the aisle** the pallets were last seen in; pallets with no known location are their
   own group.
2. The desk opens on the first pallet: the id, *last seen in* its bin, the description, item
   and quantity, **‹ ›** through the aisle, and the pallet system framed under it. Nothing is
   scanned in the app; the pallet is booked in that screen.
3. Found it: tap **Found — next**. The office is told at once: Clock in Number, scanner, time; the bin it
   is booked into is in the pallet system. **›** leaves one; **Aisles** goes back.
4. A find with no signal is kept on the gun and sent with the next signal.

## 6 — The cycle program, day to day

**Cycle counts** runs on one program for the year. Nothing has to be uploaded to it: a list
of bins is all a cycle count needs. Whenever bins need counting:

1. **Lists → Send out a list of bins**: type or scan a bin and press **Enter** — the box is
   ready for the next — or paste a whole column, or choose a CSV / Excel file with a *Bin* or
   *Bin Location* column. Optionally a name, and **For** a clock-in number to keep the bins for
   one person. **Send to the scanners.** Bins the program has not seen join its bin list by
   themselves; a bin already waiting on another list is left there and the page says so. A
   second send the same day joins that day's list: one list a day. **Edit** on a list renames
   it, changes who it is for, and puts bins on or takes them off (a counted bin stays).
2. Counters sign on to the gun with **Cycle count** and their Clock in Number alone, **Start counting
   the list**, and for each bin: scan the bin, scan every pallet in it with its quantity,
   **Next bin**. Any pallet ID is taken; the gun never shows what is expected there.
3. **Still open** shows the bins sent out and not yet counted.
4. **Results**: pick a list to see every pallet counted on it, and **Download CSV**. With an
   inventory report on the program (Program & data — optional), each line also shows the
   report's quantity and bin and the difference, and pallets the report puts in a counted bin
   that were not found are listed.
5. A list that should not be counted after all: **Remove** (or **Clear rest** once some of it
   is counted) on the Lists tab. Counts already recorded are kept.

6. **The daily list** (Program & data) makes a list by itself on the days and hour you pick —
   the bins that differed last time, then the oldest — and sends it out or leaves it as a
   banner over the box to check. **Print** gives a walk sheet; **Undo edit** puts the last edit
   back; every bin in Results opens its history; **By aisle** / **By counter** under the
   accuracy chart show where the misses gather; **Send the differences to Adjustments** puts
   them on Inventory Control for approval. **Missed twice in a row** (Results) are the bins a
   recount has not fixed — look at the bin itself. **Office copy** of the walk sheet and *Still
   open* show each bin's last count for you; never hand that copy to the counter.

Each list is *the* count for its bins: with an inventory report on the program, second counts
and adjustments work as on a full count, on the cycle program, for inventory control to read.

## 7 — The pallet system under the desks

Both desks open the web address an admin sets under *Settings → Connections → Pallet system*,
framed under the strip. A system whose sign-in does not stick inside a plain frame (ASP.NET sites,
most in-house systems) is shown **through this app** instead — still framed under the strip, but
fetched by the server and shown as part of this site, so the sign-in sticks; sign in once in the
frame and it stays. Only when the server cannot reach the system does the admin set it to **its own
window**: the office desk then has **Open this pallet in the pallet system**, one window that stays
open beside the page and moves to each pallet, and the gun one big button that opens it on its own
screen. With `{pallet}`, `{from}`, `{to}` in the address the system opens on the pallet in hand.
The scanners never show the address. With no address set the desks say so and the strip still
works. Scanners pick a change up when they are next online.

## 8 — When something goes wrong

| What you see | What it means | What to do |
|---|---|---|
| The gun does not offer Front2Back | No moves are waiting, or the job is unticked under Settings → Scanners → Jobs on the scanners | Build a move list; an admin ticks the job back on |
| The gun does not offer Not in Location | Nothing on the list, or the job is unticked | Add to the list; an admin ticks the job back on |
| A pallet on the gun's desk cannot be moved | The bin behind is not empty, or the pallet is not there | Leave it with ›; skip it with the reason from Front bins |
| No pallet system under the strip | No address set (the gun says so), or the system refuses to be framed | Settings → Connections → Pallet system (admin). A system that refuses framing cannot appear on the gun; work it from the office desk's new-tab link |
| A move was done but the list still shows it open | The gun had no signal | It uploads with the next signal; Refresh on the gun pushes it |
| A found pallet is still on the list | Same | Same; the gun's Refresh sends it |
| Upload refused: *row N: bin is not on this count* | The move list names a bin the newest bin list does not have | Fix the row, or upload the bin list first |
| *every bin on that list is already waiting* | Those bins are on a list nobody has finished | Let that list be counted, or Remove it on the Lists tab and send yours |
| *no bins in that list* | The box was empty, or the file has no bin column | Type or paste the codes, or use a file with a Bin / Bin Location column |
| You do not know what a message means | — | Paste it into **User guide → Ask the guide** |
