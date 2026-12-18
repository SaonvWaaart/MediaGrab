// Pure-JS Fragmented MP4 (ISO-BMFF) Muxer for merging video + audio fMP4 tracks
// Used for YouTube adaptiveFormats and Bilibili DASH (.m4s) streams
(function (root) {
  'use strict';

  function readFourCC(bytes, offset) {
    return String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
  }

  function parseBoxes(bytes, start = 0, end = bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxes = [];
    let offset = start;
    while (offset + 8 <= end) {
      let size = dv.getUint32(offset, false);
      const type = readFourCC(bytes, offset + 4);
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        size = Number(dv.getBigUint64(offset + 8, false));
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;
      boxes.push({
        type,
        offset,
        size,
        headerSize,
        dataStart: offset + headerSize,
        end: offset + size,
      });
      offset += size;
    }
    return boxes;
  }

  function makeBox(type, childrenOrPayload) {
    const parts = Array.isArray(childrenOrPayload) ? childrenOrPayload : [childrenOrPayload];
    let totalPayload = 0;
    for (const p of parts) totalPayload += p.byteLength;
    const totalSize = 8 + totalPayload;
    const out = new Uint8Array(totalSize);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, totalSize, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let pos = 8;
    for (const p of parts) {
      out.set(p, pos);
      pos += p.byteLength;
    }
    return out;
  }

  function sliceBox(bytes, box) {
    return bytes.slice(box.offset, box.end);
  }

  function setTrackIdInTrak(trakBytes, newTrackId) {
    const copy = new Uint8Array(trakBytes);
    const boxes = parseBoxes(copy, 8, copy.length);
    const tkhd = boxes.find((b) => b.type === 'tkhd');
    if (tkhd) {
      const version = copy[tkhd.dataStart];
      const trackIdOffset = version === 1 ? tkhd.dataStart + 20 : tkhd.dataStart + 12;
      const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
      dv.setUint32(trackIdOffset, newTrackId, false);
    }
    return copy;
  }

  function getTrakTimescale(trakBytes) {
    const boxes = parseBoxes(trakBytes, 8, trakBytes.length);
    const mdia = boxes.find((b) => b.type === 'mdia');
    if (!mdia) return 1000;
    const mdiaBoxes = parseBoxes(trakBytes, mdia.dataStart, mdia.end);
    const mdhd = mdiaBoxes.find((b) => b.type === 'mdhd');
    if (!mdhd) return 1000;
    const version = trakBytes[mdhd.dataStart];
    const dv = new DataView(trakBytes.buffer, trakBytes.byteOffset, trakBytes.byteLength);
    const tsOffset = version === 1 ? mdhd.dataStart + 20 : mdhd.dataStart + 12;
    return dv.getUint32(tsOffset, false) || 1000;
  }

  function setTrackIdInTrex(trexBytes, newTrackId) {
    const copy = new Uint8Array(trexBytes);
    const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
    // header(8) + version/flags(4) -> track_ID at offset 12
    dv.setUint32(12, newTrackId, false);
    return copy;
  }

  function buildDefaultTrex(trackId) {
    const payload = new Uint8Array(24);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, 0, false); // version + flags
    dv.setUint32(4, trackId, false); // track_ID
    dv.setUint32(8, 1, false); // default_sample_description_index
    dv.setUint32(12, 0, false); // default_sample_duration
    dv.setUint32(16, 0, false); // default_sample_size
    dv.setUint32(20, 0, false); // default_sample_flags
    return makeBox('trex', payload);
  }

  function patchMvhdNextTrackId(mvhdBytes, nextTrackId) {
    const copy = new Uint8Array(mvhdBytes);
    const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
    // next_track_ID is always the final 4 bytes of mvhd
    dv.setUint32(copy.length - 4, nextTrackId, false);
    return copy;
  }

  function extractFragments(bytes, trackId, timescale) {
    const topBoxes = parseBoxes(bytes);
    const fragments = [];
    for (let i = 0; i < topBoxes.length; i++) {
      const box = topBoxes[i];
      if (box.type === 'moof') {
        const nextBox = topBoxes[i + 1];
        if (!nextBox || nextBox.type !== 'mdat') continue;
        const moofCopy = sliceBox(bytes, box);
        const mdatSlice = bytes.subarray(nextBox.offset, nextBox.end);

        let decodeTimeSec = fragments.length; // fallback monotonic order
        const moofChildren = parseBoxes(moofCopy, 8, moofCopy.length);
        const dv = new DataView(moofCopy.buffer, moofCopy.byteOffset, moofCopy.byteLength);

        for (const child of moofChildren) {
          if (child.type === 'traf') {
            const trafChildren = parseBoxes(moofCopy, child.dataStart, child.end);
            for (const tc of trafChildren) {
              if (tc.type === 'tfhd') {
                // header(8) + version/flags(4) -> track_ID at dataStart + 4
                dv.setUint32(tc.dataStart + 4, trackId, false);
              } else if (tc.type === 'tfdt') {
                const version = moofCopy[tc.dataStart];
                const baseTime =
                  version === 1
                    ? Number(dv.getBigUint64(tc.dataStart + 4, false))
                    : dv.getUint32(tc.dataStart + 4, false);
                decodeTimeSec = baseTime / timescale;
              }
            }
          }
        }

        fragments.push({
          moof: moofCopy,
          mdat: mdatSlice,
          decodeTimeSec,
          trackId,
        });
        i++; // skip paired mdat
      }
    }
    return fragments;
  }

  function setMoofSequenceNumber(moofBytes, seqNum) {
    const children = parseBoxes(moofBytes, 8, moofBytes.length);
    const mfhd = children.find((b) => b.type === 'mfhd');
    if (mfhd) {
      const dv = new DataView(moofBytes.buffer, moofBytes.byteOffset, moofBytes.byteLength);
      dv.setUint32(mfhd.dataStart + 4, seqNum, false);
    }
  }

  /**
   * Merge a fragmented MP4 video Uint8Array and audio Uint8Array into a single MP4 Uint8Array.
   * @param {Uint8Array} videoBytes
   * @param {Uint8Array} audioBytes
   * @returns {Uint8Array}
   */
  function muxFragmentedMp4(videoBytes, audioBytes) {
    const vTop = parseBoxes(videoBytes);
    const aTop = parseBoxes(audioBytes);

    const vFtyp = vTop.find((b) => b.type === 'ftyp');
    const vMoov = vTop.find((b) => b.type === 'moov');
    const aMoov = aTop.find((b) => b.type === 'moov');

    if (!vMoov || !aMoov) {
      throw new Error('Invalid MP4 input: missing moov box');
    }

    const vMoovChildren = parseBoxes(videoBytes, vMoov.dataStart, vMoov.end);
    const aMoovChildren = parseBoxes(audioBytes, aMoov.dataStart, aMoov.end);

    const vMvhd = vMoovChildren.find((b) => b.type === 'mvhd');
    const vTrak = vMoovChildren.find((b) => b.type === 'trak');
    const aTrak = aMoovChildren.find((b) => b.type === 'trak');

    if (!vMvhd || !vTrak || !aTrak) {
      throw new Error('Invalid MP4 input: missing mvhd or trak box');
    }

    const patchedMvhd = patchMvhdNextTrackId(sliceBox(videoBytes, vMvhd), 3);
    const patchedVTrak = setTrackIdInTrak(sliceBox(videoBytes, vTrak), 1);
    const patchedATrak = setTrackIdInTrak(sliceBox(audioBytes, aTrak), 2);

    const vTimescale = getTrakTimescale(patchedVTrak);
    const aTimescale = getTrakTimescale(patchedATrak);

    // Build merged mvex
    const vMvex = vMoovChildren.find((b) => b.type === 'mvex');
    const aMvex = aMoovChildren.find((b) => b.type === 'mvex');
    const mvexParts = [];

    if (vMvex) {
      const vMvexChildren = parseBoxes(videoBytes, vMvex.dataStart, vMvex.end);
      const mehd = vMvexChildren.find((b) => b.type === 'mehd');
      if (mehd) mvexParts.push(sliceBox(videoBytes, mehd));
      const vTrex = vMvexChildren.find((b) => b.type === 'trex');
      mvexParts.push(vTrex ? setTrackIdInTrex(sliceBox(videoBytes, vTrex), 1) : buildDefaultTrex(1));
    } else {
      mvexParts.push(buildDefaultTrex(1));
    }

    if (aMvex) {
      const aMvexChildren = parseBoxes(audioBytes, aMvex.dataStart, aMvex.end);
      const aTrex = aMvexChildren.find((b) => b.type === 'trex');
      mvexParts.push(aTrex ? setTrackIdInTrex(sliceBox(audioBytes, aTrex), 2) : buildDefaultTrex(2));
    } else {
      mvexParts.push(buildDefaultTrex(2));
    }

    const mergedMvex = makeBox('mvex', mvexParts);
    const mergedMoov = makeBox('moov', [patchedMvhd, patchedVTrak, patchedATrak, mergedMvex]);

    // Extract & interleave fragments
    const vFrags = extractFragments(videoBytes, 1, vTimescale);
    const aFrags = extractFragments(audioBytes, 2, aTimescale);

    if (vFrags.length === 0 || aFrags.length === 0) {
      throw new Error('Streams are not fragmented MP4 (missing moof/mdat)');
    }

    const allFrags = vFrags.concat(aFrags);
    allFrags.sort((x, y) => {
      if (x.decodeTimeSec !== y.decodeTimeSec) return x.decodeTimeSec - y.decodeTimeSec;
      return x.trackId - y.trackId;
    });

    for (let i = 0; i < allFrags.length; i++) {
      setMoofSequenceNumber(allFrags[i].moof, i + 1);
    }

    const ftypBytes = vFtyp
      ? sliceBox(videoBytes, vFtyp)
      : makeBox(
          'ftyp',
          new Uint8Array([
            0x69, 0x73, 0x6f, 0x6d, // isom
            0x00, 0x00, 0x02, 0x00, // minor_version
            0x69, 0x73, 0x6f, 0x35, // iso5
            0x64, 0x61, 0x73, 0x68, // dash
            0x6d, 0x70, 0x34, 0x31, // mp41
          ])
        );

    let totalLen = ftypBytes.byteLength + mergedMoov.byteLength;
    for (const f of allFrags) {
      totalLen += f.moof.byteLength + f.mdat.byteLength;
    }

    const output = new Uint8Array(totalLen);
    let pos = 0;
    output.set(ftypBytes, pos);
    pos += ftypBytes.byteLength;
    output.set(mergedMoov, pos);
    pos += mergedMoov.byteLength;
    for (const f of allFrags) {
      output.set(f.moof, pos);
      pos += f.moof.byteLength;
      output.set(f.mdat, pos);
      pos += f.mdat.byteLength;
    }

    return output;
  }

  const api = {
    parseBoxes,
    muxFragmentedMp4,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.MediaGrabMp4Muxer = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
