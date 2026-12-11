import { describe, expect, it } from "vitest";
import {
  isPicture, pictureAcceptForm, pictureScheduleBody, pictureSubtitle, pictureTypeLabel, postsToLine, reviewScreen, slideAlt, slideAspect, slideUrl, stepSlide,
} from "@/components/reels/picture-logic";

const carousel = { kind: "carousel" as const, ref: "abc", slides: ["slide-01.jpg", "slide-02.jpg", "slide-03.jpg", "slide-04.jpg", "slide-05.jpg"] };
const image = { kind: "image" as const, ref: "def", slides: ["slide-01.jpg"] };
const video = { kind: "video" as const, ref: "ghi", slides: [] as string[] };

describe("which screen a row gets", () => {
  it("sends pictures to the picture screens and videos to the video ones", () => {
    expect(reviewScreen(carousel)).toBe("picture");
    expect(reviewScreen(image)).toBe("picture");
    expect(reviewScreen(video)).toBe("video");
    expect(isPicture(video)).toBe(false);
  });
});

describe("picture wording", () => {
  it("names the tile subtitle", () => {
    expect(pictureSubtitle(carousel)).toBe("Carousel · 5 pictures");
    expect(pictureSubtitle(image)).toBe("Single picture");
  });
  it("names what will be posted", () => {
    expect(postsToLine(carousel)).toBe("Posts to Instagram as a carousel of 5 pictures");
    expect(postsToLine(image)).toBe("Posts to Instagram as a single picture");
    expect(pictureTypeLabel(carousel)).toBe("carousel");
    expect(pictureTypeLabel(image)).toBe("picture post");
  });
  it("writes useful alt text", () => {
    expect(slideAlt(1, 5, "Arena night")).toBe("Slide 2 of 5: Arena night");
  });
});

describe("slide urls and paging", () => {
  it("builds the media url for a slide and the thumb", () => {
    expect(slideUrl(carousel, "slide-02.jpg")).toBe("/api/reels/media?ref=abc&file=slide-02.jpg");
    expect(slideUrl(carousel, "thumb.jpg")).toBe("/api/reels/media?ref=abc&file=thumb.jpg");
    expect(slideUrl(carousel, "slide-02.jpg", true)).toBe("/api/reels/media?ref=abc&file=slide-02.jpg&clean=1");
  });
  it("frames the slides at their own shape, from 1.91:1 to 4:5", () => {
    expect(slideAspect({ slideSize: null })).toBe(0.8);
    expect(slideAspect({ slideSize: { width: 1080, height: 1350 } })).toBe(0.8);
    expect(slideAspect({ slideSize: { width: 1080, height: 1080 } })).toBe(1);
    expect(slideAspect({ slideSize: { width: 4000, height: 1000 } })).toBe(1.91);
    expect(slideAspect({ slideSize: { width: 1000, height: 3000 } })).toBe(0.8);
  });
  it("stops at both ends", () => {
    expect(stepSlide(0, -1, 5)).toBe(0);
    expect(stepSlide(4, 1, 5)).toBe(4);
    expect(stepSlide(1, 1, 5)).toBe(2);
    expect(stepSlide(0, 1, 0)).toBe(0);
  });
});

describe("what a picture piece sends", () => {
  it("schedules with exactly ref, caption and when", () => {
    const body = pictureScheduleBody(carousel, "Hello", "2026-12-05T09:00");
    expect(Object.keys(body).sort()).toEqual(["caption", "ref", "when"]);
    expect(body).toEqual({ ref: "abc", caption: "Hello", when: new Date("2026-12-05T09:00").toISOString() });
  });
  it("adds collaborators only when there are some", () => {
    expect(pictureScheduleBody(carousel, "Hello", "2026-12-05T09:00", ["a", "b"])).toMatchObject({ collaborators: ["a", "b"] });
    expect(pictureScheduleBody(carousel, "Hello", "2026-12-05T09:00", [])).not.toHaveProperty("collaborators");
  });
  it("adds the people tagged only when there are some", () => {
    expect(pictureScheduleBody(carousel, "Hello", "2026-12-05T09:00", [], ["t1", "t2"])).toMatchObject({ userTags: ["t1", "t2"] });
    expect(pictureScheduleBody(carousel, "Hello", "2026-12-05T09:00", ["a"], [])).not.toHaveProperty("userTags");
  });
  it("accepts with no voice-over and no opening text, and no trim (the accept route requires both fields)", () => {
    const form = pictureAcceptForm(carousel);
    expect(Object.fromEntries(form.entries())).toEqual({ ref: carousel.ref, voice: "0", hook: "" });
  });
});
