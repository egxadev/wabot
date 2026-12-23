import type { GoogleGenAI } from '@google/genai';
import type { GowaClient } from '../whatsapp/client.js';

export function wrapPcm16InWav(
  pcmBuffer: Buffer,
  sampleRate = 24000,
  numChannels = 1
): Buffer {
  // Already has a RIFF/WAV header
  if (
    pcmBuffer.byteLength >= 44 &&
    pcmBuffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    pcmBuffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return pcmBuffer;
  }

  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.byteLength;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (Linear PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function cleanTextForSpeech(raw: string, maxChars = 1200): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_~#>]/g, '')
    .replace(/•/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}...`;
}

function parseSampleRateFromMime(mimeType: string | undefined): number {
  if (!mimeType) return 24000;
  const match = /rate=(\d+)/i.exec(mimeType);
  if (!match) return 24000;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000
    ? parsed
    : 24000;
}

async function synthesizeSpeechWav(
  ai: GoogleGenAI,
  text: string,
  options: { ttsModel: string; voiceName: string }
): Promise<Buffer> {
  const spoken = cleanTextForSpeech(text);
  if (!spoken) {
    throw new Error('Teks untuk suara tidak boleh kosong.');
  }

  const response = await ai.models.generateContent({
    model: options.ttsModel,
    contents: `Bacakan dengan nada ramah, jelas, dan natural dalam bahasa Indonesia:\n${spoken}`,
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: options.voiceName,
          },
        },
      },
    },
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find(
    (p) => 'inlineData' in p && Boolean(p.inlineData?.data)
  );
  const inlineData = audioPart?.inlineData;
  if (!inlineData?.data) {
    throw new Error('Gemini TTS tidak mengembalikan data audio.');
  }

  const rawBuf = Buffer.from(inlineData.data, 'base64');
  const sampleRate = parseSampleRateFromMime(inlineData.mimeType);
  return wrapPcm16InWav(rawBuf, sampleRate, 1);
}

export async function sendVoiceNoteReply(
  ai: GoogleGenAI,
  gowa: GowaClient,
  params: {
    chatId: string;
    spokenText: string;
    ttsModel: string;
    voiceName: string;
    replyMessageId?: string;
  }
): Promise<{ messageId?: string; pttUsed: boolean }> {
  const wav = await synthesizeSpeechWav(ai, params.spokenText, {
    ttsModel: params.ttsModel,
    voiceName: params.voiceName,
  });

  return gowa.sendAudio({
    phone: params.chatId,
    filename: 'assistant-voice.wav',
    content: wav,
    mimeType: 'audio/wav',
    ptt: true,
    reply_message_id: params.replyMessageId,
  });
}

export async function answerWithVoiceNote(
  ai: GoogleGenAI,
  gowa: GowaClient,
  params: {
    chatId: string;
    prompt: string;
    textModel: string;
    ttsModel: string;
    voiceName: string;
    replyMessageId?: string;
    styleInstruction?: string;
  }
): Promise<{ transcript: string; messageId?: string; pttUsed: boolean }> {
  const textResp = await ai.models.generateContent({
    model: params.textModel,
    contents: [
      'Jawab permintaan berikut dalam bahasa Indonesia percakapan lisan yang natural untuk dibacakan lewat Voice Note WhatsApp.',
      ...(params.styleInstruction ? [params.styleInstruction] : []),
      'Maksimal 80 kata, langsung ke inti, tanpa simbol markdown, tanpa bullet, dan tanpa URL.',
      `Permintaan: ${params.prompt}`,
    ].join('\n'),
  });

  const transcript =
    textResp.text?.trim() || 'Maaf, saya belum bisa menyiapkan jawaban suara saat ini.';

  const sent = await sendVoiceNoteReply(ai, gowa, {
    chatId: params.chatId,
    spokenText: transcript,
    ttsModel: params.ttsModel,
    voiceName: params.voiceName,
    replyMessageId: params.replyMessageId,
  });

  return {
    transcript,
    messageId: sent.messageId,
    pttUsed: sent.pttUsed,
  };
}
