// Sprite0's own Famicom Disk System BIOS (the 8KB ROM in the RAM adapter, $E000-$FFFF).
//
// Disk games need a BIOS: it boots the disk, and games call its routines to load more files,
// save, read the controllers and so on. Nintendo's BIOS (disksys.rom) is still the default when
// you have your own dump in ~/.sprite0/bios. When you don't, Sprite0 uses this one instead.
//
// CLEAN ROOM: this was written only from public documentation of what the BIOS does (the nesdev
// wiki pages "FDS BIOS", "FDS disk format" and "Family Computer Disk System": the entry point
// addresses, their inputs and outputs, the vectors, the reset flags, the error numbers and the
// disk layout). No Nintendo code or data was looked at or copied. Every routine is our own; the
// font is our own drawing; the boot screen is our own.
// The entry points have to sit at the same addresses as Nintendo's, because games JSR straight to
// them. Most are a JMP to our code further up; a few are packed 2-4 bytes apart and fall into
// each other instead.
//
// What's different from Nintendo's: no Famicom logo animation and no license screen (the license
// file is still loaded where games expect it); loading reads the drive by polling instead of with
// IRQs; writes aren't read back to verify them (the emulated drive never fails a write).
import { assemble } from "./asm6502.js";

// ---------------- the font (our own 1-bit drawings) ----------------
// tile numbers follow the character order Famicom disk games use for text: 0-9 = $00-$09,
// A-Z = $0A-$23, space = $24, then - . , ! at $25-$28 (that last part is our own pick).
// The font sits at the very start of the ROM, 8 bytes (1 bit per pixel) a character: $E000-$E147,
// right up to the first entry point. Some games copy their text font straight out of the BIOS ROM
// from there (Halley Wars reads $E000-$E7FF as 1-bit tiles), so ours is where they look.
const GLYPHS = {
  0: ".###.  #...#  #..##  #.#.#  ##..#  #...#  .###.",
  1: "..#..  .##..  ..#..  ..#..  ..#..  ..#..  .###.",
  2: ".###.  #...#  ....#  ..##.  .#...  #....  #####",
  3: "####.  ....#  ....#  .###.  ....#  ....#  ####.",
  4: "...#.  ..##.  .#.#.  #..#.  #####  ...#.  ...#.",
  5: "#####  #....  ####.  ....#  ....#  #...#  .###.",
  6: "..##.  .#...  #....  ####.  #...#  #...#  .###.",
  7: "#####  ....#  ...#.  ..#..  .#...  .#...  .#...",
  8: ".###.  #...#  #...#  .###.  #...#  #...#  .###.",
  9: ".###.  #...#  #...#  .####  ....#  ...#.  .##..",
  A: "..#..  .#.#.  #...#  #...#  #####  #...#  #...#",
  B: "####.  #...#  #...#  ####.  #...#  #...#  ####.",
  C: ".###.  #...#  #....  #....  #....  #...#  .###.",
  D: "###..  #..#.  #...#  #...#  #...#  #..#.  ###..",
  E: "#####  #....  #....  ####.  #....  #....  #####",
  F: "#####  #....  #....  ####.  #....  #....  #....",
  G: ".###.  #...#  #....  #.###  #...#  #...#  .####",
  H: "#...#  #...#  #...#  #####  #...#  #...#  #...#",
  I: ".###.  ..#..  ..#..  ..#..  ..#..  ..#..  .###.",
  J: "..###  ...#.  ...#.  ...#.  ...#.  #..#.  .##..",
  K: "#...#  #..#.  #.#..  ##...  #.#..  #..#.  #...#",
  L: "#....  #....  #....  #....  #....  #....  #####",
  M: "#...#  ##.##  #.#.#  #.#.#  #...#  #...#  #...#",
  N: "#...#  ##..#  #.#.#  #..##  #...#  #...#  #...#",
  O: ".###.  #...#  #...#  #...#  #...#  #...#  .###.",
  P: "####.  #...#  #...#  ####.  #....  #....  #....",
  Q: ".###.  #...#  #...#  #...#  #.#.#  #..#.  .##.#",
  R: "####.  #...#  #...#  ####.  #.#..  #..#.  #...#",
  S: ".####  #....  #....  .###.  ....#  ....#  ####.",
  T: "#####  ..#..  ..#..  ..#..  ..#..  ..#..  ..#..",
  U: "#...#  #...#  #...#  #...#  #...#  #...#  .###.",
  V: "#...#  #...#  #...#  #...#  #...#  .#.#.  ..#..",
  W: "#...#  #...#  #...#  #.#.#  #.#.#  ##.##  #...#",
  X: "#...#  #...#  .#.#.  ..#..  .#.#.  #...#  #...#",
  Y: "#...#  #...#  .#.#.  ..#..  ..#..  ..#..  ..#..",
  Z: "#####  ....#  ...#.  ..#..  .#...  #....  #####",
  " ": ".....  .....  .....  .....  .....  .....  .....",
  ",": ".....  .....  .....  .....  .....  ..#..  .#...",
  "!": "..#..  ..#..  ..#..  ..#..  ..#..  .....  ..#..",
  "'": "..#..  ..#..  .#...  .....  .....  .....  .....",
  "&": ".##..  #..#.  #.#..  .#...  #.#.#  #..#.  .##.#",
  ".": ".....  .....  .....  .....  .....  .....  ..#..",
  '"': ".#.#.  .#.#.  .....  .....  .....  .....  .....",
  "?": ".###.  #...#  ....#  ..##.  ..#..  .....  ..#..",
  "-": ".....  .....  .....  .###.  .....  .....  .....",
};
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ ";
const PUNCT = "-.,!";
export const tileOf = (ch) => (CHARS.includes(ch) ? CHARS.indexOf(ch) : PUNCT.includes(ch) ? 0x25 + PUNCT.indexOf(ch) : 0x24);
const FONT_TILES = 0x29;
function fontBytes() {
  const out = new Uint8Array(FONT_TILES * 8);
  for (const [ch, rows] of Object.entries(GLYPHS)) {
    if (!CHARS.includes(ch) && !PUNCT.includes(ch)) continue;
    const t = tileOf(ch), r = rows.split(/\s+/);
    r.forEach((row, y) => { let b = 0; for (let x = 0; x < 5; x++) if (row[x] === "#") b |= 0x40 >> x; out[t * 8 + y] = b; });
  }
  return out;
}
const bytesAsm = (bytes) => {
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) lines.push("  .byte " + [...bytes.slice(i, i + 16)].map((b) => "$" + b.toString(16).padStart(2, "0")).join(","));
  return lines.join("\n");
};
// a line of text for VRAMStructWrite: VRAM address, length, tiles
const textStruct = (row, col, text) => {
  const a = 0x2000 + row * 32 + col;
  return `  .byte $${(a >> 8).toString(16)},$${(a & 0xff).toString(16)},${text.length},` + [...text].map((c) => "$" + tileOf(c).toString(16)).join(",");
};
const centered = (row, text) => textStruct(row, (32 - text.length) >> 1, text);

const SOURCE = `
FONT_TILES = $${FONT_TILES.toString(16)}
; ======================================================================
; Sprite0 FDS BIOS (clean room, see fdsbios.js)
; ======================================================================
; zero page the disk routines use (documented as clobbered: $00-$0F)
PTR0   = $00   ; $00/$01: disk ID to compare (or another pointer)
PTR2   = $02   ; $02/$03: file list, or file header
BOOTID = $04   ; the disk's "boot read file code"
SAVESP = $05   ; stack pointer at the start of a disk attempt (errors jump back to it)
NFILES = $06   ; file count on the disk
COUNT7 = $07
FTYPE  = $08   ; file ID while matching, then the file type
MATCH  = $09   ; 0 = load this file, $FF = skip it
ADDR   = $0A   ; $0A/$0B: where the file goes
SIZE   = $0C   ; $0C/$0D: bytes left
LOADED = $0E   ; files loaded
ARG    = $0F
; the BIOS's mirrors of write-only registers
M4026 = $F9
M4025 = $FA
M4016 = $FB
SCRY  = $FC
SCRX  = $FD
MASK  = $FE
CTRL  = $FF
NMISEL = $0100
IRQSEL = $0101
RSTFLG = $0102
RSTTYP = $0103

; ----------------------------------------------------------------------
; $E000: the font, right up to the first entry point
; ----------------------------------------------------------------------
  .org $E000
Font:
${bytesAsm(fontBytes())}
FontEnd:
; ---------------- utility entry points (packed: fixed addresses) ----------------
  .org $E149
Delay131:
  JMP Delay131Body

  .org $E153
Delayms:                ; Y = milliseconds (0 = 256), about 1790 cycles each
  JMP DelaymsBody

  .org $E161
DisPFObj:
  LDA MASK
  AND #$E7
MaskStore:
  STA MASK
  STA $2001
  RTS
  .org $E16B
EnPFObj:
  LDA MASK
  ORA #$18
  BNE MaskStore
  .org $E171
DisObj:
  LDA MASK
  AND #$EF
  JMP MaskStore
  .org $E178
EnObj:
  LDA MASK
  ORA #$10
  BNE MaskStore
  .org $E17E
DisPF:
  LDA MASK
  AND #$F7
  JMP MaskStore
  .org $E185
EnPF:
  LDA MASK
  ORA #$08
  BNE MaskStore

; the NMI comes here when $0100 bits 7-6 are 00: the end of a VINTWait
  .org $E19D
VintNmi:
  LDA CTRL
  AND #$7F
  STA CTRL
  STA $2000             ; NMIs off again
  LDA $2002
  PLA                   ; throw away the NMI's return frame (the I flag stays set)
  PLA
  PLA
  PLA                   ; the $0100 that VINTWait saved
  STA NMISEL
  PLA                   ; and the caller's A
  RTS                   ; back to whoever called VINTWait

  .org $E1B2
VINTWait:               ; (changes only $FF: A, X and Y come back as they were)
  PHA
  LDA NMISEL
  PHA
  LDA #$00
  STA NMISEL
  LDA CTRL
  ORA #$80
  STA CTRL
  STA $2000
vw_loop:
  JMP vw_loop           ; the NMI ends this

; ---------------- IRQ handlers the $0101 selector picks ----------------
  .org $E1CE
IrqTransfer:            ; %01: a byte went by. returns from the routine that was waiting for it
  JMP IrqTransferBody
  .org $E1D9
IrqSkip:                ; %00nnnnnn: let n more bytes go by, then act like a transfer
  JMP IrqSkipBody
  .org $E1EF
IrqAck:                 ; %10: acknowledge, and refresh the RAM adapter's DRAM if its watchdog asks
  JMP IrqAckBody

; ---------------- disk entry points ----------------
  .org $E1F8
LoadFiles:
  JMP LoadFilesBody
  .org $E237
AppendFile:
  LDA #$FF              ; "write after the last file", then into WriteFile
  .org $E239
WriteFile:
  JMP WriteFileBody
  .org $E2B7
CheckFileCount:
  CLC                   ; carry clear = "set the count to A (no more than now)"
  BCC fc_go
  NOP
  .org $E2BB
AdjustFileCount:
  SEC                   ; carry set = "take A off the count"
fc_go:
  JMP FileCountBody
  .org $E301
SetFileCount1:
  CLC
  ADC #1
  NOP
  .org $E305
SetFileCount:
  JMP SetCountBody
  .org $E32A
GetDiskInfo:
  JMP GetDiskInfoBody
  .org $E445
CheckDiskHeader:
  JMP CheckDiskHeaderPub
  .org $E484
GetNumFiles:
  JMP GetNumFilesPub
  .org $E492
SetNumFiles:
  JMP SetNumFilesPub
  .org $E4A0
FileMatchTest:
  JMP FileMatchBody
  .org $E4DA
SkipFiles:
  JMP SkipFilesPub

; not documented: games that take over during the boot load (a file that switches NMIs on
; mid-load, so the game's NMI code runs instead of the rest of the load) call $E778 from that NMI
; code (Galaga, Emi-chan no Moero Yakyuuken). The load they interrupted left the drive running,
; so ours stops it, then returns.
  .org $E778
EndDiskOp:
  JMP DriveStop

; ---------------- more utilities ----------------
  .org $E7BB
VRAMStructWrite:
  JMP VRAMStructBody
  .org $E844
FetchDirectPtr:
  JMP FetchBody
  .org $E86A
WriteVRAMBuffer:
  JMP WriteBufBody
  .org $E8B3
ReadVRAMBuffer:
  JMP ReadBufBody
  .org $E8D2
PrepareVRAMString:
  JMP PrepStringBody
  .org $E8E1
PrepareVRAMStrings:
  JMP PrepStringsBody
  .org $E94F
GetVRAMBufferByte:
  JMP GetBufByteBody
  .org $E97D
Pixel2NamConv:
  JMP Pix2NamBody
  .org $E997
Nam2PixelConv:
  JMP Nam2PixBody
  .org $E9B1
Random:
  JMP RandomBody
  .org $E9C8
SpriteDMA:
  LDA #$00
  STA $2003
  LDA #$02
  STA $4014
  RTS
  .org $E9D3
CounterLogic:
  JMP CounterBody
  .org $E9EB
ReadPads:
  JMP ReadPadsBody
  .org $EA0D
OrPads:
  JMP OrPadsBody
  .org $EA1A
ReadDownPads:
  JMP ReadDownPadsBody
  .org $EA1F
ReadOrDownPads:
  JMP ReadOrDownPadsBody
  .org $EA36
ReadDownVerifyPads:
  JMP ReadDownVerifyBody
  .org $EA4C
ReadOrDownVerifyPads:
  JMP ReadOrDownVerifyBody
  .org $EA68
ReadDownExpPads:
  JMP ReadDownExpBody
  .org $EA84
VRAMFill:
  JMP VRAMFillBody
  .org $EAD2
MemFill:
  JMP MemFillBody
  .org $EAEA
SetScroll:
  LDA $2002
  LDA SCRX
  STA $2005
  LDA SCRY
  STA $2005
  LDA CTRL
  STA $2000
  RTS
  .org $EAFD
JumpEngine:
  JMP JumpEngineBody
  .org $EB13
ReadKeyboard:
  JMP KeyboardBody
  .org $EBAF
LoadTileset:
  JMP TilesetBody
  .org $EC22
UploadObject:
  JMP ObjectBody

; ----------------------------------------------------------------------
; boot screen text (VRAMStructWrite format)
; ----------------------------------------------------------------------
  .org $EC30
TitleText:
TitleLine1:
${centered(9, "SPRITE0")}
TitleLine2:
${centered(11, "DISK SYSTEM")}
  .byte $FF
InsertText:
${centered(17, "  INSERT A DISK  ")}
  .byte $FF
LoadingText:
${centered(17, "   NOW LOADING   ")}
  .byte $FF
ErrorText:
${centered(17, "  DISK ERROR     ")}
  .byte $FF
ERRDIGITS = $2234           ; row 17, column 20
HvcString:
  .byte "*NINTENDO-HVC*"
; error number for each of the 10 disk ID bytes
IdErrors:
  .byte $04,$05,$05,$05,$05,$06,$07,$08,$09,$10
; the disk ID the boot loader looks for: anything, as long as it's disk 1 side A
BootDiskId:
  .byte $FF,$FF,$FF,$FF,$FF,$FF,$00,$00,$FF,$FF
BootList:
  .byte $FF


; ======================================================================
; $F000: the code behind the entry points
; ======================================================================
  .org $F000

; ---------------- reset ----------------
Reset:
  SEI
  CLD
  LDA #$10
  STA $2000             ; NMIs off
  LDX #$FF
  TXS
  LDA #$00
  STA $2001
  STA $4010
  STA $4015
  LDA #$C0
  STA $4017
  ; the RAM adapter: disk registers off and on again, timer off, drive stopped
  LDA #$00
  STA $4023
  STA $4022
  LDA #$83
  STA $4023
  LDA #$2E
  STA M4025
  STA $4025
  LDA #$FF
  STA M4026
  STA $4026
  LDA #$00
  STA M4016
  STA SCRY
  STA SCRX
  LDA #$06
  STA MASK
  LDA #$10
  STA CTRL
  LDA #$C0
  STA NMISEL
  LDA #$80
  STA IRQSEL
  ; let the PPU warm up (2 vblanks)
  LDA $2002
rs_vb1:
  LDA $2002
  BPL rs_vb1
rs_vb2:
  LDA $2002
  BPL rs_vb2
  ; reset button while a game runs: straight back into the game
  LDA RSTFLG
  CMP #$35
  BNE Boot
  LDA RSTTYP
  CMP #$53
  BEQ rs_soft
  CMP #$AC
  BNE Boot
rs_soft:
  LDA #$53
  STA RSTTYP
  JMP StartGame

; ---------------- cold boot: load the disk ----------------
Boot:
  LDA #$00              ; clear RAM (not the stack page's control bytes, set just above)
  TAX
bt_clear:
  STA $00,X
  STA $0200,X
  STA $0300,X
  STA $0400,X
  STA $0500,X
  STA $0600,X
  STA $0700,X
  INX
  BNE bt_clear
  LDX #$04
bt_clear1:
  STA $0100,X
  INX
  BNE bt_clear1
  LDA #$06
  STA MASK
  LDA #$10
  STA CTRL
  LDA #$2E
  STA M4025
  LDA #$FF
  STA M4026
  LDA #$7D              ; the VRAM write buffer: $0302-$037F, empty
  STA $0300
  LDA #$00
  STA $0301
  LDA #$FF
  STA $0302
bt_again:
  JSR BootScreen
  LDA $4032
  LSR A
  BCC bt_have_disk
  JSR ShowInsert
bt_wait_disk:
  LDA $4032
  LSR A
  BCS bt_wait_disk
bt_have_disk:
  JSR ShowLoading
  JSR LoadFiles
  .word BootDiskId
  .word BootList
  BNE bt_error
  CPY #$00              ; nothing loaded: no license file either ("approval" error)
  BNE bt_loaded
  LDA #$20
bt_error:
  PHA
  JSR BootScreen
  PLA
  JSR ShowError
  ; take the disk out and put one in to try again
bt_eject:
  LDA $4032
  LSR A
  BCC bt_eject
bt_reinsert:
  LDA $4032
  LSR A
  BCS bt_reinsert
  JMP bt_again
bt_loaded:
  LDA #$00
  STA $2001
  LDA CTRL              ; (VRAM address steps by 1)
  AND #$7B
  STA $2000
  ; take our boot screen's text off the screen (only where it's still ours: a disk can load a
  ; screen of its own into the nametables)
  LDA #<TitleLine1
  LDX #>TitleLine1
  JSR EraseIfOurs
  LDA #<TitleLine2
  LDX #>TitleLine2
  JSR EraseIfOurs
  LDA #<LoadingText
  LDX #>LoadingText
  JSR EraseIfOurs
  JSR EraseFont         ; and our font from the pattern table (games expect blank tiles there)
  LDA #$35
  STA RSTFLG
  LDA #$AC
  STA RSTTYP
StartGame:
  LDA #$00
  STA $2001
  LDA #$06
  STA MASK
  LDA CTRL
  AND #$7F
  STA CTRL
  STA $2000
  LDA M4025             ; drive stopped (keeping the mirroring the game picked)
  AND #$08
  ORA #$26
  STA M4025
  STA $4025
  LDX #$FF
  TXS
  CLI
  JMP ($DFFC)

; A/X = one line of boot screen text (VRAMStructWrite form): blank it if VRAM still holds it
EraseIfOurs:
  STA $00
  STX $01
  JSR eo_addr
  LDA $2007             ; (the first read is a dummy)
  INY
  LDA ($00),Y
  TAX                   ; length
eo_cmp:
  INY
  LDA $2007
  CMP ($00),Y
  BNE eo_done
  DEX
  BNE eo_cmp
  JSR eo_addr
  INY
  LDA ($00),Y
  TAX
  LDA #$24
eo_blank:
  STA $2007
  DEX
  BNE eo_blank
eo_done:
  RTS
eo_addr:
  LDA $2002
  LDY #$00
  LDA ($00),Y
  STA $2006
  INY
  LDA ($00),Y
  STA $2006
  RTS

; blank every font tile in pattern table $1000 that's still ours (the disk may have loaded
; graphics of its own over some of them)
EraseFont:
  LDA #<Font
  STA $00
  LDA #>Font
  STA $01
  LDA #$00
  STA $02
  LDA #$10
  STA $03
  LDX #FONT_TILES
ef_tile:
  JSR ef_addr
  LDA $2007             ; (the first read is a dummy)
  LDY #$00
ef_p0:
  LDA $2007
  CMP ($00),Y
  BNE ef_next
  INY
  CPY #8
  BNE ef_p0
ef_p1:
  LDA $2007
  BNE ef_next
  INY
  CPY #16
  BNE ef_p1
  JSR ef_addr
  LDA #$00
  LDY #16
ef_zero:
  STA $2007
  DEY
  BNE ef_zero
ef_next:
  CLC
  LDA $00
  ADC #8
  STA $00
  BCC ef_vram
  INC $01
ef_vram:
  CLC
  LDA $02
  ADC #16
  STA $02
  BCC ef_count
  INC $03
ef_count:
  DEX
  BNE ef_tile
  RTS
ef_addr:
  LDA $2002
  LDA $03
  STA $2006
  LDA $02
  STA $2006
  RTS

; the boot screen: our font in pattern table $1000, a black screen with white text
BootScreen:
  LDA #$00
  STA $2001
  LDA #$10
  STA CTRL
  STA $2000
  LDA #$10              ; font into $1000-$128F, the pattern table the boot screen uses.
  JSR LoadFont          ; ($0000-$0FFF is left alone: games that load only part of it count on
                        ; the rest being blank, like Emi-chan no Moero Yakyuuken's title screen)
  LDA #$20              ; all 4 nametables: blank tiles, attributes 0 (games that take
  LDX #$24              ; over mid-load can show any of them)
  LDY #$00
  JSR VRAMFill
  LDA #$24
  LDX #$24
  LDY #$00
  JSR VRAMFill
  LDA #$28
  LDX #$24
  LDY #$00
  JSR VRAMFill
  LDA #$2C
  LDX #$24
  LDY #$00
  JSR VRAMFill
  LDA $2002             ; palette: black + white
  LDA #$3F
  STA $2006
  LDA #$00
  STA $2006
  LDX #$08
bs_pal:
  LDA #$0F
  STA $2007
  LDA #$30
  STA $2007
  STA $2007
  STA $2007
  DEX
  BNE bs_pal
  JSR VRAMStructWrite
  .word TitleText
ScreenOn:
  LDA $2002
bs_wait:
  LDA $2002             ; switch the picture on at the start of a vblank
  BPL bs_wait
  LDA #$00
  STA $2005
  STA $2005
  LDA CTRL
  STA $2000
  LDA #$0A
  STA $2001
  RTS
ShowInsert:
  JSR ScreenOff
  JSR VRAMStructWrite
  .word InsertText
  JMP ScreenOn
ShowLoading:
  JSR ScreenOff
  JSR VRAMStructWrite
  .word LoadingText
  JMP ScreenOn
ShowError:              ; A = error number (2 decimal digits, BCD)
  PHA
  JSR ScreenOff
  JSR VRAMStructWrite
  .word ErrorText
  LDA #>ERRDIGITS
  STA $2006
  LDA #<ERRDIGITS
  STA $2006
  PLA
  PHA
  LSR A
  LSR A
  LSR A
  LSR A
  STA $2007
  PLA
  AND #$0F
  STA $2007
  JMP ScreenOn
ScreenOff:
  LDA $2002
so_wait:
  LDA $2002
  BPL so_wait
  LDA #$00
  STA $2001
  RTS
; A = $00 or $10: our 41 font tiles at that pattern table (plane 0 = the drawing, plane 1 = 0)
LoadFont:
  LDX $2002
  STA $2006
  LDA #$00
  STA $2006
  STA ADDR
  LDA #>Font
  STA ADDR+1
  LDA #<Font
  STA ADDR
  LDX #FONT_TILES
lf_tile:
  LDY #$00
lf_lo:
  LDA (ADDR),Y
  STA $2007
  INY
  CPY #$08
  BNE lf_lo
  LDA #$00
  LDY #$08
lf_hi:
  STA $2007
  DEY
  BNE lf_hi
  CLC
  LDA ADDR
  ADC #$08
  STA ADDR
  BCC lf_next
  INC ADDR+1
lf_next:
  DEX
  BNE lf_tile
  RTS

; ---------------- interrupts ----------------
Nmi:                    ; $0100 bits 7-6 pick where it goes
  BIT NMISEL
  BPL nmi_0x
  BVC nmi_10
  JMP ($DFFA)
nmi_10:
  JMP ($DFF8)
nmi_0x:
  BVC nmi_00
  JMP ($DFF6)
nmi_00:
  JMP VintNmi

Irq:                    ; $0101 bits 7-6 pick where it goes
  BIT IRQSEL
  BPL irq_0x
  BVC irq_10
  JMP ($DFFE)
irq_10:
  JMP IrqAck
irq_0x:
  BVC irq_00
  JMP IrqTransfer
irq_00:
  JMP IrqSkip

IrqAckBody:
  PHA
  LDA $4030             ; acknowledges the timer IRQ
  AND #$02
  BEQ ia_done
  JSR Delay131
ia_done:
  PLA
  RTI

; the transfer IRQ: drop the interrupt's return frame and return straight to the routine that
; was waiting for the byte (with the byte in A when reading)
IrqTransferBody:
  PLA
  PLA
  PLA
  LDA M4025
  AND #$04
  BEQ it_write
  LDA $4031
  RTS
it_write:
  RTS

IrqSkipBody:
  PHA
  LDA IRQSEL
  AND #$3F
  BEQ is_last
  DEC IRQSEL
  LDA $4031             ; let this byte go by
  PLA
  RTI
is_last:
  PLA
  JMP IrqTransferBody

; ---------------- small helpers ----------------
Delay131Body:           ; with the JSR and the JMP: exactly 131 cycles, nothing changed
  PHP
  PHA
  LDA #13
d131_loop:
  SEC
  SBC #1
  BNE d131_loop
  NOP
  NOP
  NOP
  NOP
  NOP
  PLA
  PLP
  RTS
DelaymsBody:
dm_outer:
  LDX #137
dm_inner:
  NOP
  NOP
  NOP
  NOP
  DEX
  BNE dm_inner
  JMP dm_pad            ; (3 cycles: 1790 a loop)
dm_pad:
  DEY
  BNE dm_outer
  RTS

; FetchDirectPtr: the 2 bytes after our caller's JSR are a pointer: put it in $00/$01 and make
; the caller return past them
FetchBody:
  TSX
  LDA $0103,X
  STA $05
  LDA $0104,X
  STA $06
  LDY #$01
  LDA ($05),Y
  STA $00
  INY
  LDA ($05),Y
  STA $01
  CLC
  LDA $05
  ADC #$02
  STA $0103,X
  LDA $06
  ADC #$00
  STA $0104,X
  RTS

; the same as FetchDirectPtr, but using only A, X, Y, $00 and $01 (for routines documented to
; leave $05/$06 alone)
FetchPtr00:
  TSX
  LDA $0103,X
  STA $00
  LDA $0104,X
  STA $01
  CLC
  LDA $0103,X
  ADC #$02
  STA $0103,X
  LDA $0104,X
  ADC #$00
  STA $0104,X
  LDY #$01
  LDA ($00),Y
  TAX
  INY
  LDA ($00),Y
  STA $01
  STX $00
  RTS

; two direct pointers: the first ends up in $00/$01, the second in $02/$03
FetchTwo:
  TSX                   ; (the pointers are after OUR caller's caller: do the fetch's work here)
  LDA $0103,X
  STA $05
  LDA $0104,X
  STA $06
  LDY #$01
  LDA ($05),Y
  STA $00
  INY
  LDA ($05),Y
  STA $01
  INY
  LDA ($05),Y
  STA $02
  INY
  LDA ($05),Y
  STA $03
  CLC
  LDA $05
  ADC #$04
  STA $0103,X
  LDA $06
  ADC #$00
  STA $0104,X
  RTS
FetchOne:               ; the same for one pointer, into $00/$01
  TSX
  LDA $0103,X
  STA $05
  LDA $0104,X
  STA $06
  LDY #$01
  LDA ($05),Y
  STA $00
  INY
  LDA ($05),Y
  STA $01
  CLC
  LDA $05
  ADC #$02
  STA $0103,X
  LDA $06
  ADC #$00
  STA $0104,X
  RTS

; ======================================================================
; the disk drive
; ======================================================================
SetCtrl:
  STA M4025
  STA $4025
  RTS
; motor on, head back to the start of the disk, then let it run (read mode)
DriveStart:
  LDA M4025
  AND #$08
  ORA #$27
  JSR SetCtrl
  LDX #$20
ds_hold:
  DEX
  BNE ds_hold
  LDA M4025
  AND #$08
  ORA #$25
  JSR SetCtrl
ds_ready:
  LDA $4032
  LSR A
  BCS Err01             ; no disk
  LSR A
  BCS ds_ready          ; not ready yet
  LDA $4033
  BPL Err02             ; drive batteries
  RTS
DriveStop:
  LDA M4025
  AND #$08
  ORA #$26
  JMP SetCtrl
Err01:
  LDA #$01
  JMP DiskError
Err02:
  LDA #$02
  JMP DiskError
Err03:
  LDA #$03
  JMP DiskError

; wait for the drive to pass the next byte (end of the disk = error \$28 reading, \$29 writing)
WaitByte:
wb_poll:
  LDA $4030
  ASL A                 ; bit 6 (end of the disk) -> N, bit 1 (a byte went by) -> bit 2
  BMI wb_end
  AND #$04
  BNE wb_got
  LDA $4032
  LSR A
  BCC wb_poll
  JMP Err01             ; the disk came out
wb_got:
  RTS
wb_end:
  LDA M4025
  AND #$04
  BEQ wb_end_w
  LDA #$28
  JMP DiskError
wb_end_w:
  LDA #$29
  JMP DiskError
ReadByte:
  JSR WaitByte
  LDA $4031
  RTS

; start reading a block: A = the block type it must be (errors \$22-\$25 otherwise)
BlockStart:
  PHA
  LDA M4025
  ORA #$40
  JSR SetCtrl
  JSR ReadByte
  TSX
  CMP $0101,X
  BNE bs_wrong
  PLA
  RTS
bs_wrong:
  PLA
  CLC
  ADC #$21
  JMP DiskError
; finish a block: its 2 CRC bytes, then stop transferring until the next one
BlockEnd:
  LDA M4025
  ORA #$10
  JSR SetCtrl
  JSR ReadByte
  JSR ReadByte
  LDA $4030
  AND #$10
  BNE be_crc
  LDA M4025
  AND #$AF
  JMP SetCtrl
be_crc:
  LDA #$27
  JMP DiskError
SkipBytes:              ; X = how many
  JSR ReadByte
  DEX
  BNE SkipBytes
  RTS

; an error anywhere inside a disk attempt: back to the attempt's caller with A = error number
DiskError:
  LDX SAVESP
  TXS
  PHA
  JSR DriveStop
  LDY LOADED
  PLA
  RTS

; block 1: check "*NINTENDO-HVC*" and the disk ID. MATCH bit 7 set = copy the ID to (PTR0) instead
ReadHeader:
  LDA #$01
  JSR BlockStart
  LDY #$00
rh_hvc:
  JSR ReadByte
  CMP HvcString,Y
  BNE rh_hvc_bad
  INY
  CPY #14
  BNE rh_hvc
  LDY #$00
rh_id:
  JSR ReadByte
  BIT MATCH
  BMI rh_copy
  PHA
  LDA (PTR0),Y
  CMP #$FF
  BEQ rh_skip
  TSX
  CMP $0101,X
  BEQ rh_skip
  PLA
  LDA IdErrors,Y
  JMP DiskError
rh_skip:
  PLA
  JMP rh_next
rh_copy:
  STA (PTR0),Y
rh_next:
  INY
  CPY #10
  BNE rh_id
  JSR ReadByte
  STA BOOTID
  LDX #30
  JSR SkipBytes
  JMP BlockEnd
rh_hvc_bad:
  LDA #$21
  JMP DiskError

; block 2 -> NFILES
ReadCount:
  LDA #$02
  JSR BlockStart
  JSR ReadByte
  STA NFILES
  JMP BlockEnd

; block 3: ID (-> FTYPE, then matched against the list), address, size, type
ReadFileHeader:
  LDA #$03
  JSR BlockStart
  JSR ReadByte          ; file number
  JSR ReadByte
  STA FTYPE
  JSR FileMatchBody
  LDX #$08              ; the name
  JSR SkipBytes
  JSR ReadByte
  STA ADDR
  JSR ReadByte
  STA ADDR+1
  JSR ReadByte
  STA SIZE
  JSR ReadByte
  STA SIZE+1
  JSR ReadByte
  STA FTYPE
  JMP BlockEnd

; block 4: the file's data, to the CPU or the PPU, or nowhere (not wanted, or a bad address)
ReadFileData:
  LDA #$04
  JSR BlockStart
  LDA MATCH
  BNE rd_dummy
  CLC                   ; address + size past $FFFF: nowhere
  LDA ADDR
  ADC SIZE
  LDA ADDR+1
  ADC SIZE+1
  BCC rd_fits
  LDA SIZE
  ORA SIZE+1
  BNE rd_dummy
rd_fits:
  LDA FTYPE
  BNE rd_ppu
  LDA ADDR+1            ; CPU: below $2000 only $x200-$x7FF
  CMP #$20
  BCS rd_cpu
  AND #$07
  CMP #$02
  BCC rd_dummy
rd_cpu:
  LDY #$00
rc_loop:
  LDA SIZE
  ORA SIZE+1
  BEQ rd_done
  JSR ReadByte
  STA (ADDR),Y
  INC ADDR
  BNE rc_dec
  INC ADDR+1
rc_dec:
  JSR DecSize
  JMP rc_loop
; VRAM can only be written with the picture off (writes while the PPU draws land in the wrong
; places). While booting, the boot screen just goes off. When a game loads, the picture goes off
; for the file ($FE too, so a game's NMI code can't switch it back on halfway) and comes back the
; way the game had it afterwards.
rd_ppu:
  LDA RSTFLG
  CMP #$35
  BEQ rp_game
  LDA #$00
  STA $2001
  JSR PpuTransfer
  JMP BlockEnd
rp_game:
  LDA MASK
  PHA
  AND #$E7
  STA MASK
  STA $2001
  JSR PpuTransfer
  PLA
  STA MASK
  STA $2001
  JMP BlockEnd
rd_dummy:
  LDA SIZE
  ORA SIZE+1
  BEQ rd_done
  JSR ReadByte
  JSR DecSize
  JMP rd_dummy
rd_done:
  JMP BlockEnd
PpuTransfer:
  LDA $2002
  LDA ADDR+1
  STA $2006
  LDA ADDR
  STA $2006
rp_loop:
  LDA SIZE
  ORA SIZE+1
  BEQ rp_end
  JSR ReadByte
  STA $2007
  JSR DecSize
  JMP rp_loop
rp_end:
  RTS
DecSize:
  LDA SIZE
  BNE dsz
  DEC SIZE+1
dsz:
  DEC SIZE
  RTS

; FileMatchTest: is file FTYPE (its ID) in the list at (PTR2)? MATCH = 0 yes, $FF no.
; a list that starts with $FF means "every file up to the boot read file code"
FileMatchBody:
  LDY #$00
  LDA (PTR2),Y
  CMP #$FF
  BNE fm_list
  LDA BOOTID
  CMP FTYPE
  BCS fm_yes
  BCC fm_no
fm_list:
  LDA (PTR2),Y
  CMP #$FF
  BEQ fm_no
  CMP FTYPE
  BEQ fm_yes
  INY
  CPY #20
  BNE fm_list
fm_no:
  LDA #$FF
  STA MATCH
  RTS
fm_yes:
  LDA #$00
  STA MATCH
  INC LOADED
  RTS

; skip NFILES files (header + data each)
SkipFilesBody:
  LDA NFILES
  BEQ sf_done
  JSR ReadFileHeaderOnly
  JSR SkipFileData
  DEC NFILES
  JMP SkipFilesBody
sf_done:
  RTS
ReadFileHeaderOnly:     ; block 3, keeping just the size
  LDA #$03
  JSR BlockStart
  LDX #12               ; file number, ID, name, address
  JSR SkipBytes
  JSR ReadByte
  STA SIZE
  JSR ReadByte
  STA SIZE+1
  JSR ReadByte
  JMP BlockEnd
SkipFileData:
  LDA #$04
  JSR BlockStart
  JMP rd_dummy

; ---------------- writing ----------------
; switch to writing: N bytes of gap (zeros). X = N
WriteGap:
  LDA M4025
  AND #$08
  ORA #$21              ; motor on, running, write mode, no data yet (= gap)
  JSR SetCtrl
  LDA $4032
  AND #$04
  BEQ wg_loop
  JMP Err03             ; write-protected
wg_loop:
  JSR WaitByte
  LDA #$00
  STA $4024
  DEX
  BNE wg_loop
  RTS
; the start of a block: the $80 mark, then the block type in A
WriteBlockStart:
  PHA
  LDA #$80
  STA $4024
  LDA M4025
  ORA #$40
  JSR SetCtrl
  PLA
PutByte:                ; wait for the last byte to go out, then hand over this one
  PHA
  JSR WaitByte
  PLA
  STA $4024
  RTS
; the end of a block: its CRC (the drive makes it), then a few bytes of gap
WriteBlockEnd:
  JSR WaitByte          ; the last data byte went out
  LDA M4025
  ORA #$10
  JSR SetCtrl
  LDX #66               ; about 2 bytes' time for the 2 CRC bytes
wbe_wait:
  DEX
  BNE wbe_wait
  LDX #$04
  JSR WriteGap
  LDA M4025             ; back to reading
  AND #$08
  ORA #$25
  JMP SetCtrl

; block 2 with count A
WriteCount:
  PHA
  LDX #128
  JSR WriteGap
  LDA #$02
  JSR WriteBlockStart
  PLA
  JSR PutByte
  JMP WriteBlockEnd

; ======================================================================
; the disk routines games call
; ======================================================================
LoadFilesBody:
  JSR FetchTwo
  LDA #$00
  STA MATCH
  JSR LoadAttempt
  BEQ lf_ok
  JSR LoadAttempt
lf_ok:
  RTS
LoadAttempt:
  TSX
  STX SAVESP
  LDA #$00
  STA LOADED
  STA MATCH
  JSR DriveStart
  JSR ReadHeader
  JSR ReadCount
la_file:
  LDA NFILES
  BEQ la_end
  JSR ReadFileHeader
  JSR ReadFileData
  DEC NFILES
  JMP la_file
la_end:
  JSR DriveStop
  LDY LOADED
  LDA #$00
  RTS

; WriteFile (A = position, $FF = after the last file): disk ID at $00, file header at $02
WriteFileBody:
  STA ARG
  JSR FetchTwo
  JSR WriteAttempt
  BEQ wf_ok
  JSR WriteAttempt
wf_ok:
  RTS
WriteAttempt:
  TSX
  STX SAVESP
  LDA #$00
  STA MATCH
  STA LOADED
  JSR DriveStart        ; 1st pass: how many files are there?
  JSR ReadHeader
  JSR ReadCount
  LDA ARG
  CMP NFILES
  BCC wa_pos
  LDA NFILES            ; append (or past the end: right after the last file)
wa_pos:
  STA COUNT7
  JSR DriveStart        ; 2nd pass: write
  JSR ReadHeader
  LDA COUNT7
  CLC
  ADC #$01
  JSR WriteCount
  LDA COUNT7
  STA NFILES
  JSR SkipFilesBody
  ; the file header block
  LDX #128
  JSR WriteGap
  LDA #$03
  JSR WriteBlockStart
  LDA COUNT7
  JSR PutByte
  LDY #$00
wa_hdr:
  LDA (PTR2),Y
  JSR PutByte
  INY
  CPY #14
  BNE wa_hdr
  JSR WriteBlockEnd
  ; the data block, from RAM or VRAM
  LDY #$0B
  LDA (PTR2),Y
  STA SIZE
  INY
  LDA (PTR2),Y
  STA SIZE+1
  LDY #$0E
  LDA (PTR2),Y
  STA ADDR
  INY
  LDA (PTR2),Y
  STA ADDR+1
  INY
  LDA (PTR2),Y
  STA FTYPE
  BEQ wa_gap
  LDA $2002             ; from VRAM: set the address, and the first read is a dummy
  LDA ADDR+1
  STA $2006
  LDA ADDR
  STA $2006
  LDA $2007
wa_gap:
  LDX #128
  JSR WriteGap
  LDA #$04
  JSR WriteBlockStart
wa_data:
  LDA SIZE
  ORA SIZE+1
  BEQ wa_end
  LDA FTYPE
  BNE wa_vram
  LDY #$00
  LDA (ADDR),Y
  INC ADDR
  BNE wa_put
  INC ADDR+1
  JMP wa_put
wa_vram:
  LDA $2007
wa_put:
  JSR PutByte
  JSR DecSize
  JMP wa_data
wa_end:
  JSR WriteBlockEnd
  JSR DriveStop
  LDA #$00
  RTS

; CheckFileCount (carry clear) / AdjustFileCount (carry set): disk ID pointer, A
FileCountBody:
  STA ARG
  LDA #$00
  ROR A
  STA FTYPE             ; bit 7 = adjust
  JSR FetchOne
  JSR CountAttempt
  BEQ fc_ok
  JSR CountAttempt
fc_ok:
  RTS
CountAttempt:
  TSX
  STX SAVESP
  LDA #$00
  STA MATCH
  STA LOADED
  JSR DriveStart
  JSR ReadHeader
  JSR ReadCount
  LDA ARG
  CMP NFILES
  BEQ ca_ok
  BCC ca_ok
  LDA #$31
  JMP DiskError
ca_ok:
  BIT FTYPE
  BPL ca_set
  LDA NFILES
  SEC
  SBC ARG
ca_set:
  STA COUNT7
  JSR DriveStart
  JSR ReadHeader
  LDA COUNT7
  JSR WriteCount
  JSR DriveStop
  LDA #$00
  RTS

; SetFileCount: disk ID pointer, A = the new count
SetCountBody:
  STA ARG
  JSR FetchOne
  JSR SetCountAttempt
  BEQ sc_ok
  JSR SetCountAttempt
sc_ok:
  RTS
SetCountAttempt:
  TSX
  STX SAVESP
  LDA #$00
  STA MATCH
  STA LOADED
  JSR DriveStart
  JSR ReadHeader
  LDA ARG
  JSR WriteCount
  JSR DriveStop
  LDA #$00
  RTS

; GetDiskInfo: pointer to a buffer: the 10-byte disk ID, the file count, each file's ID and
; name, then the disk size (high, low) = the files' sizes + 261 per file
GetDiskInfoBody:
  JSR FetchOne
  JSR InfoAttempt
  BEQ gi_ok
  JSR InfoAttempt
gi_ok:
  RTS
InfoAttempt:
  TSX
  STX SAVESP
  LDA #$00
  STA LOADED
  LDA #$80
  STA MATCH             ; ReadHeader: copy the ID out
  JSR DriveStart
  JSR ReadHeader
  JSR ReadCount
  LDA PTR0              ; PTR2 = buffer + 10
  CLC
  ADC #10
  STA PTR2
  LDA PTR0+1
  ADC #$00
  STA PTR2+1
  LDA NFILES
  JSR InfoPut
  LDA #$00
  STA LOADED            ; $0E/$0F = disk size
  STA ARG
  LDA NFILES
  STA COUNT7
ia_file:
  LDA COUNT7
  BEQ ia_end
  LDA #$03
  JSR BlockStart
  JSR ReadByte          ; file number
  LDX #$09              ; ID + name
ia_name:
  JSR ReadByte
  JSR InfoPut
  DEX
  BNE ia_name
  JSR ReadByte          ; address
  JSR ReadByte
  JSR ReadByte          ; size: kept for skipping the data, and added up (+261 a file)
  STA SIZE
  JSR ReadByte
  STA SIZE+1
  CLC
  LDA SIZE
  ADC LOADED
  STA LOADED
  LDA SIZE+1
  ADC ARG
  STA ARG
  LDA LOADED
  CLC
  ADC #<261
  STA LOADED
  LDA ARG
  ADC #>261
  STA ARG
  JSR ReadByte          ; type
  JSR BlockEnd
  JSR SkipFileData
  DEC COUNT7
  JMP ia_file
ia_end:
  LDA ARG
  JSR InfoPut
  LDA LOADED
  JSR InfoPut
  JSR DriveStop
  LDA #$00
  STA LOADED
  RTS
InfoPut:                ; A -> (PTR2), next
  LDY #$00
  STA (PTR2),Y
  INC PTR2
  BNE ip_done
  INC PTR2+1
ip_done:
  RTS

; the low-level ones, for games that drive the disk themselves. Errors come back in A.
CheckDiskHeaderPub:
  JSR cdh_go
  RTS
cdh_go:
  TSX
  STX SAVESP
  LDA #$00
  STA MATCH
  JSR ReadHeader
  LDA #$00
  RTS
GetNumFilesPub:
  JSR gnf_go
  RTS
gnf_go:
  TSX
  STX SAVESP
  JSR ReadCount
  LDA #$00
  RTS
SetNumFilesPub:
  STA ARG
  JSR snf_go
  RTS
snf_go:
  TSX
  STX SAVESP
  LDA ARG
  JSR WriteCount
  LDA #$00
  RTS
SkipFilesPub:
  JSR skf_go
  RTS
skf_go:
  TSX
  STX SAVESP
  JSR SkipFilesBody
  LDA #$00
  RTS

; ======================================================================
; VRAM helpers
; ======================================================================
; VRAMStructWrite: address (high, low), control (bits 0-5 length, 0 = 64; bit 6 fill; bit 7
; step 32), data... repeated. $4C lo hi = go into another struct, $60 = come back, bit 7 = end
VRAMStructBody:
  JSR FetchDirectPtr
vs_next:
  LDY #$00
  LDA ($00),Y
  CMP #$4C
  BEQ vs_call
  CMP #$60
  BEQ vs_ret
  CMP #$80
  BCS vs_end
  LDX $2002
  STA $2006
  INY
  LDA ($00),Y
  STA $2006
  INY
  LDA ($00),Y           ; control
  PHA
  LDA CTRL
  AND #$FB
  STA CTRL
  PLA
  PHA
  BPL vs_step1
  LDA CTRL
  ORA #$04
  STA CTRL
vs_step1:
  LDA CTRL
  STA $2000
  PLA
  PHA
  AND #$3F
  BNE vs_len
  LDA #64
vs_len:
  TAX
  PLA
  AND #$40
  BNE vs_fill
  INY
vs_copy:
  LDA ($00),Y
  STA $2007
  INY
  DEX
  BNE vs_copy
  JMP vs_advance
vs_fill:
  INY
  LDA ($00),Y
vs_fill_loop:
  STA $2007
  DEX
  BNE vs_fill_loop
  INY
vs_advance:             ; skip Y bytes
  TYA
  CLC
  ADC $00
  STA $00
  BCC vs_next
  INC $01
  JMP vs_next
vs_call:
  LDA $01               ; remember where we are, go into the other struct
  PHA
  LDA $00
  PHA
  INY
  LDA ($00),Y
  TAX
  INY
  LDA ($00),Y
  STA $01
  STX $00
  JMP vs_next
vs_ret:
  PLA
  STA $00
  PLA
  STA $01
  LDY #$03              ; past the call
  JMP vs_advance
vs_end:
  RTS

; WriteVRAMBuffer: the buffer at $0302 (address, length, bytes... $FF at the end)
WriteBufBody:
  LDA CTRL
  AND #$FB
  STA CTRL
  STA $2000
  LDX #$00
wv_next:
  LDA $0302,X
  BMI wv_end
  LDY $2002
  STA $2006
  LDA $0303,X
  STA $2006
  LDA $0304,X
  AND #$3F
  BNE wv_len
  LDA #64
wv_len:
  TAY
  INX
  INX
  INX
wv_copy:
  LDA $0302,X
  STA $2007
  INX
  DEY
  BNE wv_copy
  JMP wv_next
wv_end:
  LDA #$FF
  STA $0302
  LDA #$00
  STA $0301
  RTS

; ReadVRAMBuffer: X = where the records start ($0300+X), Y = how many. each: address hi, lo, byte
ReadBufBody:
rv_next:
  LDA $2002
  LDA $0300,X
  STA $2006
  LDA $0301,X
  STA $2006
  LDA $2007             ; (the first read is a dummy)
  LDA $2007
  STA $0302,X
  INX
  INX
  INX
  DEY
  BNE rv_next
  RTS

; PrepareVRAMString: A = address high, X = low, Y = length, pointer to the data.
; A = $FF done, $01 = doesn't fit in the buffer
PrepStringBody:
  STA $02
  STX $03
  STY $04
  JSR FetchDirectPtr
PrepOne:                ; ($00) = data, $02/$03 = address, $04 = length
  LDA $0301
  CLC
  ADC #$03
  BCS ps_nofit
  ADC $04
  BCS ps_nofit
  CMP $0300
  BEQ ps_fits
  BCS ps_nofit
ps_fits:
  STA $06
  LDX $0301
  LDA $02
  STA $0302,X
  LDA $03
  STA $0303,X
  LDA $04
  STA $0304,X
  LDY #$00
  LDA $04
  BEQ ps_term
ps_copy:
  LDA ($00),Y
  STA $0305,X
  INX
  INY
  CPY $04
  BNE ps_copy
ps_term:
  LDX $06
  LDA #$FF
  STA $0302,X
  STX $0301
  RTS                   ; (A = $FF)
ps_nofit:
  LDA #$01
  RTS

; PrepareVRAMStrings: A = address high, X = low, pointer to: height<<4 | width, then the rows
PrepStringsBody:
  STA $02
  STX $03
  JSR FetchDirectPtr
  LDY #$00
  LDA ($00),Y
  AND #$0F
  STA $04               ; width
  LDA ($00),Y
  LSR A
  LSR A
  LSR A
  LSR A
  STA $05               ; height
  ; does it all fit? (3 + width) * height
  LDA #$00
  LDX $05
pss_size:
  BEQ pss_sized
  CLC
  ADC #$03
  BCS ps_nofit
  ADC $04
  BCS ps_nofit
  DEX
  JMP pss_size
pss_sized:
  CLC
  ADC $0301
  BCS ps_nofit
  CMP $0300
  BEQ pss_ok
  BCS ps_nofit
pss_ok:
  INC $00               ; past the size byte
  BNE pss_row
  INC $01
pss_row:
  LDA $05
  BEQ pss_done
  JSR PrepOne
  LDA $00               ; next row of data
  CLC
  ADC $04
  STA $00
  BCC pss_addr
  INC $01
pss_addr:
  LDA $03               ; next row on screen (+32)
  CLC
  ADC #32
  STA $03
  BCC pss_dec
  INC $02
pss_dec:
  DEC $05
  JMP pss_row
pss_done:
  LDA #$FF
  RTS

; GetVRAMBufferByte: X = read buffer start, Y = record number (from 1), $00/$01 = VRAM address
GetBufByteBody:
  TXA
gb_find:
  DEY
  BEQ gb_found
  CLC
  ADC #$03
  JMP gb_find
gb_found:
  TAX
  LDA $0300,X
  CMP $00
  BNE gb_miss
  LDA $0301,X
  CMP $01
  BNE gb_miss
  LDA $0302,X
  CLC
  RTS
gb_miss:
  LDA $00
  STA $0300,X
  LDA $01
  STA $0301,X
  SEC
  RTS

; pixel (Y $02, X $03) <-> nametable address ($00 high, $01 low), first nametable, no scroll
Pix2NamBody:
  LDA $02
  LSR A
  LSR A
  LSR A
  LSR A
  LSR A
  LSR A
  ORA #$20
  STA $00
  LDA $02
  AND #$38
  ASL A
  ASL A
  STA $01
  LDA $03
  LSR A
  LSR A
  LSR A
  ORA $01
  STA $01
  RTS
Nam2PixBody:
  LDA $01
  ASL A
  ASL A
  ASL A
  STA $03
  LDA $01
  AND #$E0
  LSR A
  LSR A
  STA $02
  LDA $00
  AND #$03
  ASL A
  ASL A
  ASL A
  ASL A
  ASL A
  ASL A
  ORA $02
  STA $02
  RTS

; Random: Y bytes of shift register at zero page X. new bit 7 = bit 1 of byte 0 xor bit 1 of byte 1
RandomBody:
  LDA $00,X
  AND #$02
  STA $00
  LDA $01,X
  AND #$02
  EOR $00
  CLC
  BEQ rn_shift
  SEC
rn_shift:
  ROR $00,X
  INX
  DEY
  BNE rn_shift
  RTS

; CounterLogic: zero page counters X..A. the first counts 9..0 and starts over; each time it
; does, every other one that isn't 0 yet goes down by 1
CounterBody:
  STA $00
  DEC $00,X
  BPL cl_done
  LDA #$09
  STA $00,X
cl_next:
  CPX $00
  BCS cl_done
  INX
  LDA $00,X
  BEQ cl_next
  DEC $00,X
  JMP cl_next
cl_done:
  RTS

; ---------------- controllers ----------------
; ReadPads: $F5/$F6 = controllers 1/2, $00/$01 = expansion port 1/2 (A = bit 7 ... Right = bit 0)
ReadPadsBody:
  LDA M4016
  ORA #$01
  STA $4016
  LDA M4016
  STA $4016
  LDX #$08
rp_bit:
  LDA $4016
  LSR A
  ROL $F5
  LSR A
  ROL $00
  LDA $4017
  LSR A
  ROL $F6
  LSR A
  ROL $01
  DEX
  BNE rp_bit
  RTS
OrPadsBody:
  LDA $F5
  ORA $00
  STA $F5
  LDA $F6
  ORA $01
  STA $F6
  RTS
; what's held goes to $F7/$F8, what was just pressed to $F5/$F6
Presses:
  LDX #$01
pr_loop:
  LDA $F7,X
  EOR #$FF
  AND $F5,X
  PHA
  LDA $F5,X
  STA $F7,X
  PLA
  STA $F5,X
  DEX
  BPL pr_loop
  RTS
ReadDownPadsBody:
  JSR ReadPadsBody
  JMP Presses
ReadOrDownPadsBody:
  JSR ReadPadsBody
  JSR OrPadsBody
  JMP Presses
; read until two reads in a row agree (a DMC fetch can garble a read)
ReadDownVerifyBody:
rdv_again:
  JSR ReadPadsBody
  LDA $F6
  PHA
  LDA $F5
  PHA
  JSR ReadPadsBody
  PLA
  CMP $F5
  BNE rdv_bad1
  PLA
  CMP $F6
  BNE rdv_again
  JMP Presses
rdv_bad1:
  PLA
  JMP rdv_again
ReadOrDownVerifyBody:
rodv_again:
  JSR ReadPadsBody
  JSR OrPadsBody
  LDA $F6
  PHA
  LDA $F5
  PHA
  JSR ReadPadsBody
  JSR OrPadsBody
  PLA
  CMP $F5
  BNE rodv_bad1
  PLA
  CMP $F6
  BNE rodv_again
  JMP Presses
rodv_bad1:
  PLA
  JMP rodv_again
; all four kept apart: $F5-$F8 held (pad 1, pad 2, expansion 1, 2), $F1-$F4 just pressed
ReadDownExpBody:
  LDA $F5
  PHA
  LDA $F6
  PHA
  JSR ReadPadsBody
  PLA
  EOR #$FF
  AND $F6
  STA $F2
  PLA
  EOR #$FF
  AND $F5
  STA $F1
  LDA $F7
  EOR #$FF
  AND $00
  STA $F3
  LDA $F8
  EOR #$FF
  AND $01
  STA $F4
  LDA $00
  STA $F7
  LDA $01
  STA $F8
  RTS

; ---------------- filling ----------------
; VRAMFill: A = address high. below $20: Y rows of 16 tiles of pattern memory filled with X.
; $20 and up: a nametable filled with X, its attributes with Y
VRAMFillBody:
  STA $00
  STX $01
  STY $02
  LDA CTRL
  AND #$FB
  STA CTRL
  STA $2000
  LDA $2002
  LDA $00
  STA $2006
  LDA #$00
  STA $2006
  LDA $00
  CMP #$20
  BCS vf_nt
  LDX $02
  LDA $01
vf_row:
  LDY #$00
vf_byte:
  STA $2007
  DEY
  BNE vf_byte
  DEX
  BNE vf_row
  RTS
vf_nt:
  LDA $01
  LDX #$03
  LDY #$00
vf_page:
  STA $2007
  DEY
  BNE vf_page
  DEX
  BNE vf_page
  LDY #$C0
vf_last:
  STA $2007
  DEY
  BNE vf_last
  LDA $02
  LDY #$40
vf_attr:
  STA $2007
  DEY
  BNE vf_attr
  RTS

; MemFill: A = value, pages X through Y
MemFillBody:
  STX $01
  LDX #$00
  STX $00
  PHA
  TYA
  TAX
  PLA
  LDY #$00
mf_loop:
  STA ($00),Y
  INY
  BNE mf_loop
  CPX $01
  BEQ mf_done
  INC $01
  JMP mf_loop
mf_done:
  RTS

; JumpEngine: A = entry number in the table of addresses right after the JSR
JumpEngineBody:
  ASL A
  TAY
  INY
  PLA
  STA $00
  PLA
  STA $01
  LDA ($00),Y
  TAX
  INY
  LDA ($00),Y
  STA $01
  STX $00
  JMP ($0000)

; ReadKeyboard: the Family BASIC keyboard, 9 rows into $08..$00 (row 0 at $08), column 0 in
; the low 4 bits, column 1 in the high 4, 1 = pressed. A = $FF, or $00 if no keyboard answers
; (with nothing plugged in, every key reads as pressed). Uses A, X, Y, $00-$08 and $FB.
KeyboardBody:
  LDA #$05              ; reset to row 0
  STA $4016
  LDX #$08
  LDY #$00              ; rows that aren't "everything pressed"
kb_row:
  LDA #$04              ; column 0
  STA $4016
  JSR kb_read
  STA $00,X
  LDA #$06              ; column 1
  STA $4016
  JSR kb_read
  ASL A
  ASL A
  ASL A
  ASL A
  ORA $00,X
  STA $00,X
  CMP #$FF
  BEQ kb_next
  INY
kb_next:
  DEX
  BPL kb_row
  LDA M4016
  STA $4016
  CPY #$00
  BEQ kb_none
  LDA #$FF
  RTS
kb_none:
  LDA #$00
  RTS
kb_read:                ; 4 keys in bits 1-4, 0 = pressed -> 1 = pressed in bits 0-3
  LDA $4017
  LSR A
  EOR #$0F
  AND #$0F
  RTS

; LoadTileset: A = flags + the tile within the row (bits 4-7), Y = the address high byte,
; X = tiles, pointer = RAM. flags: bit 0 fill, bit 1 read (from VRAM) instead of write,
; bits 2-3 kind: 0 = 2 planes (16 bytes a tile), 1 = 1 plane: plane 0 = data, plane 1 = fill,
; 2 = plane 0 = fill, plane 1 = data, 3 = plane 0 = data XOR fill, plane 1 = data.
; (fill = $FF if the fill bit is set, else $00.) Reading keeps only the data plane(s).
; Uses only A, X, Y and $00-$04.
TilesetBody:
  STA $02
  STY $03
  STX $04
  JSR FetchPtr00
  LDA CTRL
  AND #$FB
  STA CTRL
  STA $2000
ts_tile:
  LDA $04
  BNE ts_go
  RTS
ts_go:
  LDA $2002
  LDA $03
  STA $2006
  LDA $02
  AND #$F0
  STA $2006
  LDA $02
  AND #$02
  BNE ts_read
  ; ---- writing ----
  LDA $02
  AND #$0C
  BNE ts_w1
  LDY #$00              ; 2 planes
ts_w16:
  LDA ($00),Y
  STA $2007
  INY
  CPY #16
  BNE ts_w16
  LDA #16
  JMP ts_advance
ts_w1:
  LDY #$00              ; plane 0
ts_w1p0:
  LDA $02
  AND #$0C
  CMP #$04
  BEQ ts_p0data
  CMP #$08
  BEQ ts_p0fill
  JSR ts_fill           ; kind 3: data XOR fill
  EOR ($00),Y
  JMP ts_p0put
ts_p0data:
  LDA ($00),Y
  JMP ts_p0put
ts_p0fill:
  JSR ts_fill
ts_p0put:
  STA $2007
  INY
  CPY #8
  BNE ts_w1p0
  LDY #$00              ; plane 1
ts_w1p1:
  LDA $02
  AND #$0C
  CMP #$04
  BNE ts_p1data
  JSR ts_fill
  JMP ts_p1put
ts_p1data:
  LDA ($00),Y
ts_p1put:
  STA $2007
  INY
  CPY #8
  BNE ts_w1p1
  LDA #8
  JMP ts_advance
ts_fill:                ; A = the fill byte
  LDA $02
  LSR A
  LDA #$00
  BCC ts_fill0
  LDA #$FF
ts_fill0:
  RTS
  ; ---- reading ----
ts_read:
  LDA $2007             ; (the first read is a dummy)
  LDA $02
  AND #$0C
  BNE ts_r1
  LDY #$00
ts_r16:
  LDA $2007
  STA ($00),Y
  INY
  CPY #16
  BNE ts_r16
  LDA #16
  JMP ts_advance
ts_r1:
  CMP #$08              ; kind 2 keeps plane 1, kinds 1 and 3 plane 0
  BNE ts_rp0
  LDY #$08              ; skip plane 0
ts_rskip:
  LDA $2007
  DEY
  BNE ts_rskip
ts_rp0:
  LDY #$00
ts_r8:
  LDA $2007
  STA ($00),Y
  INY
  CPY #8
  BNE ts_r8
  LDA #8
ts_advance:             ; RAM pointer += A, VRAM address += 16, one tile fewer
  CLC
  ADC $00
  STA $00
  BCC ts_vram
  INC $01
ts_vram:
  LDA $02
  CLC
  ADC #$10
  STA $02
  BCC ts_count
  INC $03
ts_count:
  DEC $04
  JMP ts_tile

; UploadObject: ($00) = object: 0 flag (0 draw, $01-$7F leave alone, $80+ hide), 1 Y, 2 -,
; 3 X, 4 -, 5 animation frame, 6-7 tiles (big-endian: < $100 = first tile number, else a pointer
; to the tiles column by column), 8 flags (bit 4 flip X, bit 0 flip Y), 9 palette,
; 10 height<<4 | width, 11 OAM offset in $0200
ObjectBody:
  LDY #$00
  LDA ($00),Y
  BEQ ob_draw
  BMI ob_hide
  RTS
ob_hide:
  LDY #10
  LDA ($00),Y
  JSR ob_count          ; $04 = sprites
  LDY #11
  LDA ($00),Y
  TAX
  LDA #$F8
ob_hide_loop:
  STA $0200,X
  INX
  INX
  INX
  INX
  DEC $04
  BNE ob_hide_loop
  RTS
ob_count:               ; A = h<<4|w -> $04 = h*w, $05 = w, $06 = h
  PHA
  AND #$0F
  STA $05
  PLA
  LSR A
  LSR A
  LSR A
  LSR A
  STA $06
  LDA #$00
  LDX $06
oc_loop:
  BEQ oc_done
  CLC
  ADC $05
  DEX
  JMP oc_loop
oc_done:
  STA $04
  RTS
ob_draw:
  LDY #10
  LDA ($00),Y
  JSR ob_count
  LDA $04
  BNE ob_some
  RTS
ob_some:
  ; first tile: number or pointer, moved on by frame * w * h
  LDY #5
  LDA ($00),Y
  TAX
  LDA #$00
  STA $08
  STA $07
ob_frame:
  CPX #$00
  BEQ ob_framed
  CLC
  LDA $07
  ADC $04
  STA $07
  BCC ob_fr2
  INC $08
ob_fr2:
  DEX
  JMP ob_frame
ob_framed:
  LDY #6
  LDA ($00),Y
  STA $0A               ; $0A = high, $09 = low of the tile source
  INY
  LDA ($00),Y
  CLC
  ADC $07
  STA $09
  LDA $0A
  ADC $08
  STA $0A
  ; attributes: palette + flips
  LDY #9
  LDA ($00),Y
  AND #$03
  STA $0B
  LDY #8
  LDA ($00),Y
  AND #$10
  BEQ ob_noflipx
  LDA $0B
  ORA #$40
  STA $0B
ob_noflipx:
  LDA ($00),Y
  AND #$01
  BEQ ob_noflipy
  LDA $0B
  ORA #$80
  STA $0B
ob_noflipy:
  LDY #11
  LDA ($00),Y
  TAX                   ; X = OAM offset
  LDA #$00
  STA $07               ; column
  STA $0C               ; tile index (column by column)
ob_col:
  LDA #$00
  STA $08               ; row
ob_row:
  ; Y position: row (flipped if flip Y)
  LDA $0B
  AND #$80
  BEQ ob_ry
  LDA $06
  SEC
  SBC #$01
  SEC
  SBC $08
  JMP ob_ry2
ob_ry:
  LDA $08
ob_ry2:
  ASL A
  ASL A
  ASL A
  LDY #1
  CLC
  ADC ($00),Y
  STA $0200,X
  ; tile
  LDA $0A
  BNE ob_tptr
  LDA $09
  CLC
  ADC $0C
  JMP ob_tset
ob_tptr:
  LDY $0C
  LDA $0A
  PHA
  LDA ($09),Y
  TAY
  PLA
  TYA
ob_tset:
  STA $0201,X
  LDA $0B
  STA $0202,X
  ; X position: column (flipped if flip X)
  LDA $0B
  AND #$40
  BEQ ob_cx
  LDA $05
  SEC
  SBC #$01
  SEC
  SBC $07
  JMP ob_cx2
ob_cx:
  LDA $07
ob_cx2:
  ASL A
  ASL A
  ASL A
  LDY #3
  CLC
  ADC ($00),Y
  STA $0203,X
  INX
  INX
  INX
  INX
  INC $0C
  INC $08
  LDA $08
  CMP $06
  BNE ob_row
  INC $07
  LDA $07
  CMP $05
  BNE ob_col
  RTS

; ---------------- the CPU's vectors ----------------
  .org $FFFA
  .word Nmi
  .word Reset
  .word Irq
`;

let built = null;
// the 8KB BIOS image (assembled once, then shared)
export function sprite0FdsBios() {
  if (!built) built = assemble(SOURCE, { base: 0xe000, size: 0x2000 });
  return built.bytes;
}
// label addresses (for tests)
export function sprite0FdsBiosLabels() { sprite0FdsBios(); return built.labels; }
