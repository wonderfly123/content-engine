"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Maximize2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VIEWER_READ_ONLY } from "@/lib/auth/roles";
import type { ClipNoteDraft } from "@/lib/reels/clip-notes";
import { NO_TRIM, isEdited, trimFromKeep, type TrimState } from "@/lib/reels/edits";
import { DEFAULT_HOOK_PLACEMENT, clampHookPos, placementOf, type HookPlacement } from "@/lib/reels/hook-placement";
import { HOOK_STYLE_LOCKED_NOTE, hookStyleEditable, reviewSteps } from "@/lib/reels/review-steps";
import type { ReelCutView } from "@/lib/reels/stores/types";
import { hookStyleOf, textPalette, type HookStyle } from "@/lib/reels/text-style";
import { clearAccepting, markAccepting } from "@/lib/reels/pending-accepts";
import { draftCaptions, draftText, wordsPreview } from "@/lib/reels/words-preview";
import { useCan } from "@/lib/stores/brand-store";
import { CAPTION_MAX, CaptionField, useCaptionDraft } from "./caption-step";
import { CaptionsOverlay, CaptionsStep, useCaptionsDraft } from "./captions-step";
import { ClipEditor } from "./clip-editor";
import { ClipNotes, RequestedChanges } from "./clip-notes";
import { HookOverlay } from "./hook-overlay";
import { LiveControls, LiveFootage, togglePlay, useLiveClips } from "./live-footage";
import { DownloadCut, type DownloadSettings } from "./download-cut";
import { PendingEditPlayer } from "./pending-edit-player";
import { HookPicker, Player, Split, cutIds, patch, send } from "./shared";
import { useTextBoxSelection } from "./text-box";
import { TrimEditor } from "./trim-editor";
import { useEditedPlayback } from "./use-edited-playback";
import { useVoiceScript } from "./use-voice-script";
import { VoiceRecorder } from "./voice-recorder";

const WAIT_FOR_VIDEO = "Wait for the new video to finish, then accept with your changes.";
/** Said when an accept leaves Review and edit while its video is still being made. */
const ACCEPTED_IN_BACKGROUND = "Accepted. It moved to Final review and your video is being finished in the background.";

/** Sends a cloud cut's take straight to storage: the app gives a one-hour link for it (POST /api/reels/voice). */
async function uploadTake(cut: ReelCutView, take: Blob): Promise<void> {
  const res = await fetch("/api/reels/voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...cutIds(cut), contentType: take.type, sizeBytes: take.size }) });
  const link = (await res.json().catch(() => ({}))) as { uploadUrl?: string; uploadHeaders?: Record<string, string>; error?: string };
  if (!res.ok || !link.uploadUrl) throw new Error(link.error ?? `HTTP ${res.status}`);
  const put = await fetch(link.uploadUrl, { method: "PUT", body: take, headers: link.uploadHeaders }).catch(() => null);
  if (!put?.ok) throw new Error("Your recording could not be uploaded. Try again.");
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold"><span className="mr-2 text-muted-foreground">{n}</span>{title}</h3>
      {children}
    </section>
  );
}

/**
 * The first review, all in one place: watch and lightly edit the cut, record a voice-over or choose none,
 * pick the opening text, then accept. Everything is sent together on accept.
 *
 * What a cut offers depends on where its files are: with its local files on this server (`cut.local`) it gets the
 * voice-over and opening-text steps; with its clip list too (`cut.clips`) it gets Edit clips and notes pinned to
 * clips. A cut uploaded with its library clip list (`cut.cloudClips`) gets Edit clips and clip notes too: a saved edit
 * renders in the cloud, and until it lands the player plays the edit live from the library footage (PendingEditPlayer)
 * under a label, while the old video stays mounted but hidden. Accept never waits for that render: the server marks it
 * accepted when it already carries what the reviewer chose, otherwise it queues the accept and renders the reviewer's
 * choices as soon as the edit lands. Either way the cut moves on to Final review, where it is finished in the background.
 * Where cloud rendering is set up such a cut also gets the voice-over and opening-text steps (`cut.cloudExtras`):
 * a take is recorded here (never the AI voice), sent straight to storage on Accept, and Accept renders the text and
 * voice-over into a new video; the cut moves to Final review when it is in. Otherwise `cut.extrasNote` says why the
 * two steps are missing. Any other cut gets watch, the simple trim, Caption, Send back, Delete cut and Accept.
 *
 * The opening text and the captions are boxes on the video (TextBox): drag to move, a corner to resize the words, a side
 * to fit fewer or more words on a line, a small bar for the colour (from the brand's palette), double-click to change
 * the words. A local cut's opening text only moves and changes words (its editor draws the house look; a note says so).
 * A cut sent with caption lines also gets captions: on/off and the words of each line. Accept renders whatever differs
 * from the video. The server builds that render from what is saved; the browser only sends names and numbers it clamps.
 *
 * Where Edit clips is there (`cut.clips`) the opening text and captions are edited only in it (its side panel and its
 * player); this panel has no step for them and its player only shows them as they will be burned in. The state stays
 * here either way, so Accept sends it as one. A cut without Edit clips keeps both steps here.
 *
 * The opening text and the captions never show twice (lib/reels/words-preview.ts). While they equal what is already in
 * the video (`cut.burnedText`, `cut.burnedCaptions`) the plain video plays. When they differ, the clean library footage
 * covers the video and follows it, with the new words drawn over (live-footage.tsx); until that footage is ready the
 * changed words are not drawn and a line says they will be on the video after Accept.
 */
export function ReviewAndEdit({ cut, onDone, onSentBack }: { cut: ReelCutView; onDone: () => void | Promise<void>; onSentBack?: () => void }) {
  const local = cut.local;
  // A Viewer watches the cut: no editing, voice-over, notes, accepting or deleting (the server refuses them either way).
  const canEdit = useCan("edit");
  // Voice-over and opening text: from the local files, or rendered in the cloud for a cut with its library clip list.
  const extras = local || cut.cloudExtras;
  const cloud = hookStyleEditable(cut);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onEnd = useRef<(() => void) | null>(null);
  const [trim, setTrim] = useState<TrimState>(() => (cut.edits ? trimFromKeep(cut.edits.keep) : NO_TRIM));
  const { time, duration, keep } = useEditedPlayback(videoRef, trim, onEnd);
  // The editor's suggestion is only a starting point; the reviewer decides here.
  const [voice, setVoice] = useState(local && cut.mode === "voice");
  const [method, setMethod] = useState<"record" | "ai">("record");
  // A recording and an AI take are kept side by side: switching options shows the other one, and only Redo discards one.
  const [takes, setTakes] = useState<{ record: Blob | null; ai: Blob | null }>({ record: null, ai: null });
  const take = takes[method];
  const setTake = (next: Blob | null) => setTakes((t) => ({ ...t, [method]: next }));
  const voiceScript = useVoiceScript(cut);
  const [recording, setRecording] = useState(false);
  const [hook, setHook] = useState(cut.hook ?? cut.hookBurned ?? "");
  // The opening text can be kept without accepting; it goes on the video when the cut is accepted.
  const qc = useQueryClient();
  const [savedHook, setSavedHook] = useState(cut.hook ?? cut.hookBurned ?? "");
  const saveHook = useMutation({
    mutationFn: (text: string) => patch(cut, { action: "save_hook", hook: text }).then(() => text),
    onSuccess: (text) => { setSavedHook(text); toast.success("Opening text saved"); void qc.invalidateQueries({ queryKey: ["reels"] }); },
    onError: (e) => toast.error((e as Error).message),
  });
  // The brand's default text colour is what new opening text starts with; a colour stored on the cut wins.
  const brandPalette = textPalette(cut.brand, cut.textColor);
  const [hookStyle, setHookStyle] = useState<HookStyle>(() => hookStyleOf(cut, brandPalette));
  // The text box selected on the video. Selecting one pauses the video, so the words stay on screen while they change.
  const boxes = useTextBoxSelection(() => videoRef.current?.pause());
  const changeHookStyle = (s: Partial<HookStyle>) => setHookStyle((h) => ({ ...h, ...s }));
  const captions = useCaptionsDraft(cut);
  const [placement, setPlacement] = useState<HookPlacement>(() => (cut.hookSeconds === undefined && !cut.hookPos ? DEFAULT_HOOK_PLACEMENT : placementOf(cut, cut.seconds)));
  const caption = useCaptionDraft(cut);
  const [note, setNote] = useState("");
  const [clipNotes, setClipNotes] = useState<ClipNoteDraft[]>([]);
  // Cuts that come with their clip list open in the full-screen clip editor; older ones only get the simple trim.
  const [editingClips, setEditingClips] = useState(false);
  const takeLocksEdit = recording || Boolean(takes.record || takes.ai);
  // What may be drawn over the video, and whether the clean footage has to cover it, so words are never seen twice.
  const liveClips = useLiveClips(cut, canEdit && cut.cloudClips && !cut.rendering && Boolean(cut.burnedText || cut.burnedCaptions));
  const preview = wordsPreview({
    text: draftText(hook, placement, hookStyle, cut.seconds),
    videoText: cut.burnedText,
    captions: cut.captions ? draftCaptions(cut.captions.windows, captions) : null,
    videoCaptions: cut.burnedCaptions,
    playable: Boolean(liveClips),
  });
  const burnedIn = preview.hookInVideo;
  // A click on the footage with a text box selected only deselects it, it does not also start playback.
  const swallowClick = useRef(false);
  // A saved edit is rendering: its clips play live from the library footage instead of the old video.
  const pending = cut.rendering && cut.pendingClips?.length ? cut : null;
  useEffect(() => { if (pending) videoRef.current?.pause(); }, [pending]);
  // The render lands (the cut refetches): the new video is in place. A failed render says so under the video instead.
  const wasRendering = useRef(Boolean(cut.rendering));
  useEffect(() => {
    if (wasRendering.current && !cut.rendering && !cut.renderError) toast.success("Your edit is in");
    wasRendering.current = Boolean(cut.rendering);
  }, [cut.rendering, cut.renderError]);
  // Voice-over chosen: the music is muted for every playback. No voice-over: the music plays.
  useEffect(() => { if (videoRef.current) videoRef.current.muted = voice; }, [voice, cut.preview, editingClips]);

  const accept = useMutation({
    mutationFn: async (): Promise<ReelCutView | null> => {
      await caption.save();
      await captions.save();
      // A cloud cut's take goes straight to storage first (a request to the app cannot carry a long recording).
      if (cloud && voice && take) await uploadTake(cut, take);
      const form = new FormData();
      for (const [k, v] of Object.entries(cutIds(cut))) form.set(k, v);
      form.set("voice", voice ? "1" : "0");
      // Without the two steps the opening text cannot change here: the text already on the video goes back as is.
      form.set("hook", extras ? hook.trim() : cut.hookBurned ?? "");
      form.set("hookSeconds", String(placement.seconds));
      form.set("hookX", String(placement.x));
      form.set("hookY", String(placement.y));
      // A colour by name only; the server looks up its hex and clamps the size.
      if (cloud) {
        form.set("hookSize", String(hookStyle.size));
        form.set("hookColor", hookStyle.color);
        form.set("hookWidth", String(hookStyle.width));
      }
      if (isEdited(keep, duration)) form.set("edits", JSON.stringify(keep));
      if (local && voice && take) form.set("audio", take, "voiceover");
      const res = await fetch("/api/reels/accept", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as { cut?: ReelCutView; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      return body.cut ?? null;
    },
    // Optimistic: the cut leaves Review and edit (and this dialog closes) the moment Accept is pressed; the request keeps
    // running. If it fails, the cut comes back to the list with the reason.
    onMutate: () => markAccepting(cut.ref),
    onSuccess: (saved) => {
      toast.success(cut.rendering || saved?.rendering || saved?.finishing ? ACCEPTED_IN_BACKGROUND : "Accepted. You'll see it again in Final review.");
    },
    onError: (e) => toast.error(`${cut.title} was not accepted: ${(e as Error).message} It is back in Review and edit.`),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ["reels"] });
      // Wait for the host to refetch its own list (the board's differs from ["reels"]) before dropping the pending mark, or the cut flashes back.
      await onDone();
      clearAccepting(cut.ref);
    },
  });
  const sendBack = useMutation({
    mutationFn: async () => {
      await caption.save();
      await captions.save();
      return patch(cut, { action: "request_changes", note, clipNotes });
    },
    onSuccess: () => { toast.success(cut.changesRequested ? "Added to the notes for the editor" : clipNotes.length ? "Sent back with your notes" : "Sent back with your note"); setNote(""); setClipNotes([]); onSentBack?.(); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({
    mutationFn: () => send("/api/reels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cutIds(cut)) }),
    onSuccess: () => { toast.success("Cut deleted"); onDone(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = accept.isPending || sendBack.isPending || remove.isPending;
  // While a cloud edit renders Accept never waits (the server marks the render accepted or queues the accept); only a
  // cut without its render details (not a cloud edit) waits for the new video.
  const renderBlock = (): string | null => {
    const edit = cut.pendingEdit;
    if (!edit) return WAIT_FOR_VIDEO;
    if (edit.accept || cut.finishing) return "You accepted this cut. It is being finished in the background.";
    return voice && !take ? "Record your voice-over, or choose No voice-over." : null;
  };
  // Download gives what the player shows: unsaved captions are saved first and a cloud cut's take is sent to storage
  // (once per take), then the server renders the same choices Accept would (lib/reels/cloud-download.ts).
  const sentTake = useRef<Blob | null>(null);
  const downloadSettings = cut.cloudExtras && !local ? async (): Promise<DownloadSettings> => {
    await captions.save();
    if (cloud && voice && take && sentTake.current !== take) {
      await uploadTake(cut, take);
      sentTake.current = take;
    }
    return { voice: cloud && voice, hook: extras ? hook.trim() : cut.hookBurned ?? "", placement, style: cloud ? hookStyle : null };
  } : undefined;
  const downloadBlock = pending || cut.rendering ? "Your edit is still rendering. Download is ready when the new video lands." : cloud && voice && !take ? "Record your voice-over, or choose No voice-over, to download." : recording ? "Finish recording to download." : undefined;
  const blocked = cut.rendering ? (renderBlock() ?? (caption.over ? `The caption is over ${CAPTION_MAX} characters. Shorten it to accept.` : null)) : duration <= 0 ? "Loading the video…" : keep.length === 0 ? "Nothing is left of the video." : voice && !take ? (method === "ai" ? "Generate the AI voice-over, or choose No voice-over." : "Record your voice-over, or choose No voice-over.") : caption.over ? `The caption is over ${CAPTION_MAX} characters. Shorten it to accept.` : null;

  const choose = (on: boolean, how: "record" | "ai" = method) => {
    if (on) setMethod(how);
    setVoice(on);
    // With a voice-over chosen the cut plays without its music, so a take can be heard on its own.
    if (videoRef.current) videoRef.current.muted = on;
  };
  const choice = (on: boolean, label: string, how: "record" | "ai" = "record") => {
    const selected = voice === on && (!on || method === how);
    return (
      <button type="button" role="radio" aria-checked={selected} disabled={recording || busy} onClick={() => choose(on, on ? how : method)}
        className={`flex-1 rounded-md border px-3 py-1.5 text-sm ${selected ? "border-primary bg-primary/10 font-medium" : "hover:bg-muted"}`}>
        {label}
      </button>
    );
  };

  // Step numbers stay consecutive whichever steps this cut has; with Edit clips the text steps live there.
  const steps = reviewSteps({ extras, clips: cut.clips, captions: Boolean(cut.captions) });
  // The opening text is a box to move and resize here; the captions are, only where there is no Edit clips.
  const hookEditable = canEdit && extras;
  const textEditable = canEdit && !cut.clips;
  const seek = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = t + 0.05;
  };

  return (
    <Split video={
      <>
        {/* The text is drawn here while the playhead is inside its window, as a box to edit on the video. Where the preview already has exactly this text burned in, the box is only there to click (a ghost), so the words never show twice. */}
        {pending && <PendingEditPlayer cut={cut} muted={voice} hook={hook.trim() ? { text: hook.trim(), placement, style: hookStyle } : null} />}
        <div className={pending ? "hidden" : "flex flex-col gap-2"} onPointerDownCapture={() => { swallowClick.current = boxes.selected !== null; }}>
        <Player cut={cut} file={cut.preview} videoRef={videoRef}
          picture={preview.live && liveClips ? <LiveFootage cut={cut} clips={liveClips} videoRef={videoRef} onToggle={() => { if (!swallowClick.current) togglePlay(videoRef.current); }} /> : null}>
          {hook.trim() && (!preview.hookGhost || hookEditable) && time < placement.seconds && (
            <HookOverlay text={hook.trim()} x={placement.x} y={placement.y} size={hookStyle.size} width={hookStyle.width} color={hookStyle.color}
              onMove={hookEditable ? (x, y) => setPlacement((p) => ({ ...p, ...clampHookPos(x, y) })) : undefined}
              edit={hookEditable ? { ...boxes.of("hook"), brand: cut.brand, ghost: preview.hookGhost, onStyle: cloud ? changeHookStyle : undefined, onText: extras && !busy ? setHook : undefined } : undefined} />
          )}
          {/* Captions are drawn after the opening text, so over it, as the render burns them. */}
          {cut.captions && (!preview.captionsGhost || (textEditable && !busy)) && (
            <CaptionsOverlay draft={captions} windows={cut.captions.windows} time={time} box={textEditable && !busy ? { ...boxes.of("captions"), brand: cut.brand, ghost: preview.captionsGhost } : undefined} />
          )}
        </Player>
        {preview.live && <LiveControls videoRef={videoRef} time={time} duration={duration} />}
        {preview.live && cut.graded && <p className="text-xs text-muted-foreground">The colour grade is not shown here. It is on the final video.</p>}
        {preview.note && <p className="text-xs text-muted-foreground" role="status">{preview.note}</p>}
        </div>
        <DownloadCut cut={cut} file={cut.preview} disabledReason={downloadBlock} settings={downloadSettings} />
        {!canEdit ? null : cut.clips ? (
          <>
            {/* While rendering, the player above says so (PendingEditPlayer); editing waits for the new video. */}
            {!cut.rendering && (
              <Button variant="outline" disabled={takeLocksEdit || busy} onClick={() => { videoRef.current?.pause(); setEditingClips(true); }}>
                <Maximize2 className="mr-2 h-4 w-4" aria-hidden="true" />{cut.renderError ? "Open Edit clips again" : "Edit clips"}
              </Button>
            )}
            {steps.textInEditClips && <p className="text-xs text-muted-foreground">Captions are in Edit clips.</p>}
            {cut.renderError && !cut.rendering && (
              <p className="text-xs text-destructive" role="alert">{cut.renderError} The earlier video is still in place. Press Accept or open Edit clips to try again.</p>
            )}
            {(takeLocksEdit || cut.edited) && !cut.rendering && (
              <p className="text-xs text-muted-foreground">
                {takeLocksEdit ? "Your voice-over is timed to this cut. Redo the take to edit the clips." : "This is your edit of the cut."}
              </p>
            )}
            <ClipEditor cut={cut} open={editingClips} onClose={() => setEditingClips(false)} onSaved={onDone} hook={hook} placement={placement} onPlacement={setPlacement} hookStyle={hookStyle}
              onHookStyle={cloud ? changeHookStyle : undefined} onHookText={extras ? setHook : undefined} captions={cut.captions ? { lines: cut.captions.lines, draft: captions } : undefined}
              downloadSettings={downloadSettings} downloadBlock={downloadBlock} />
          </>
        ) : (
          <TrimEditor videoRef={videoRef} time={time} duration={duration} keep={keep} trim={trim} onChange={setTrim} locked={takeLocksEdit} />
        )}
      </>
    }>
      <RequestedChanges cut={cut} />
      {!canEdit ? <p className="text-sm text-muted-foreground">{VIEWER_READ_ONLY}</p> : <>
      <Step n={1} title="Watch and edit">
        <p className="text-xs text-muted-foreground">{cut.clips ? "Use Edit clips under the video to change any clip. Skip this if the cut is good as it is." : "Trim the start or end, or cut a section out, with the buttons under the video. Skip this if the cut is good as it is."}</p>
      </Step>
      {extras && <Step n={steps.voice} title="Voice-over">
        <div className="flex gap-2" role="radiogroup" aria-label="Voice-over">
          {choice(true, "Record voice-over")}
          {choice(false, "No voice-over")}
        </div>
        {voice && (
          <VoiceRecorder videoRef={videoRef} startAt={keep[0]?.from ?? 0} onEnd={onEnd} script={cut.script} voiceScript={voiceScript} method={cloud ? "record" : method} cutRef={cut.ref} take={take} onTake={setTake} onRecordingChange={setRecording} captions={local} disabled={busy || duration <= 0 || keep.length === 0} />
        )}
      </Step>}
      {steps.hook > 0 && <Step n={steps.hook} title="Opening text">
        <p className="text-xs text-muted-foreground">On screen for the first seconds of the video. Optional{local && voice ? ", and separate from the captions" : ""}.</p>
        <HookPicker options={cut.hookOptions ?? []} value={hook} onChange={setHook} />
        {burnedIn && <p className="text-xs text-muted-foreground">This text is already in the video.</p>}
        {hook.trim() && !burnedIn && (
          <p className="text-xs text-muted-foreground">
            {cloud ? "Click the text on the video, then drag it to move it, drag a corner or press the − and + buttons to resize it. Double-click to change the words." : `Drag the text on the video to move it. ${HOOK_STYLE_LOCKED_NOTE}`} Shows for {placement.seconds.toFixed(1)}s.
          </p>
        )}
      </Step>}
      {steps.captions > 0 && <Step n={steps.captions} title="Captions">
        <p className="text-xs text-muted-foreground">The words people say, shown on the video while they say them.</p>
        <CaptionsStep cut={cut} draft={captions} onSeek={seek} disabled={busy || recording} />
      </Step>}
      {!extras && cut.extrasNote && <p className="text-xs text-muted-foreground">{cut.extrasNote}</p>}
      {/* With captions on the video too, this one is named for what it is: the text under the post. */}
      <Step n={steps.caption} title={cut.captions ? "Post caption" : "Caption"}>
        <CaptionField draft={caption} disabled={busy} />
      </Step>
      {hookEditable && hook.trim() !== savedHook.trim() && (
        <Button variant="outline" onClick={() => saveHook.mutate(hook.trim())} disabled={busy || recording || saveHook.isPending}>
          {saveHook.isPending ? "Saving…" : "Save"}
        </Button>
      )}
      <Button onClick={() => accept.mutate()} disabled={busy || recording || blocked !== null}>
        <Check className="mr-2 h-4 w-4" aria-hidden="true" />{accept.isPending ? "Saving…" : "Accept"}
      </Button>
      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
      <section className="flex flex-col gap-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{cut.localOrigin ? "Or send it back to the editor" : "Or send it back to whoever made it"}</h3>
        {cut.clips && <ClipNotes cut={cut} videoRef={videoRef} notes={clipNotes} onChange={setClipNotes} disabled={busy || recording || Boolean(cut.rendering)} />}
        <div className="flex gap-2">
          <Input placeholder={cut.clips ? "Overall: music, pacing, anything about the whole cut" : "Say what should change"} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Overall note" />
          <Button variant="outline" onClick={() => sendBack.mutate()} disabled={busy || recording || (!note.trim() && clipNotes.length === 0)}>Send back</Button>
        </div>
      </section>
      {confirmDelete ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 p-2">
          <p className="min-w-0 flex-1 text-sm">Delete this cut? It leaves review; {cut.localOrigin ? "the video file stays on the drive" : "the video file is kept"}.</p>
          <Button size="sm" variant="destructive" onClick={() => remove.mutate()} disabled={busy}>{remove.isPending ? "Deleting…" : "Delete"}</Button>
          <Button size="sm" variant="outline" onClick={() => setConfirmDelete(false)} disabled={busy}>Keep</Button>
        </div>
      ) : (
        <Button variant="ghost" className="w-fit self-end text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)} disabled={busy || recording}>
          <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Delete cut
        </Button>
      )}
      </>}
    </Split>
  );
}
