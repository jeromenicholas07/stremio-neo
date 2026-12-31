"""What happens to the picture before and after the AI, on the graphics card.

Before: what a filmed screen needs so that its colors are the film's and its nights are
dark: the light held steady, a tilted screen straightened, the glow around everything
bright taken back (as in scatter.js), the grey veil taken off scene by scene (as in
veil.js), the film's color correction. The numbers come from the study of the copy
(study.js).

After: the film's own detail goes back in where the copy shows it well enough, and its
own light and color: the AI lifts what is black.

The slowest steps are there twice: here, and as kernels for the card (kernels/colors.py)
that give the same in a third of the time. Whoever changes one changes both.

Pictures are 1,3,h,w tensors from 0 to 1, in the video's own (gamma) values.
"""

import functools
import math

import torch
import torch.nn.functional as F

LUMA = (0.2126, 0.7152, 0.0722)


def luma(x):
    r, g, b = LUMA
    return x[:, 0:1] * r + x[:, 1:2] * g + x[:, 2:3] * b


@functools.cache
def kernels_here():
    """kernels/colors.py, or None where Triton, which builds them, doesn't work."""
    try:
        import kernels

        kernels.ready()
        from relay import backends

        if backends.triton_available():
            from kernels import colors

            return colors
    except Exception:
        pass  # slower, but it goes
    return None


def fast(x):
    """The kernels for a picture that lies on the card, where they work, else None."""
    return kernels_here() if x.is_cuda else None


# ── To and from the video's own form ────────────────────────────────────────


class Colors:
    """YUV 4:2:0, 10 bit, as ffmpeg reads and writes it.

    `beside`: each color is taken for that of every second pixel of a line, as films and
    players have it. Otherwise for what lies between two of them: a quarter to half a pixel
    off, which no filmed screen shows, but a clean film made larger does."""

    def __init__(self, matrix, device, beside=False):
        self.beside = beside
        kr, kb = {"bt601": (0.299, 0.114), "bt2020": (0.2627, 0.0593)}.get(matrix, (0.2126, 0.0722))
        kg = 1 - kr - kb
        self.back = torch.tensor([[1, 0, 2 * (1 - kr)], [1, -2 * (1 - kb) * kb / kg, -2 * (1 - kr) * kr / kg], [1, 2 * (1 - kb), 0]], device=device)
        kr, kb = LUMA[0], LUMA[2]
        self.there = torch.tensor([list(LUMA), [-kr / (2 * (1 - kb)), -LUMA[1] / (2 * (1 - kb)), 0.5], [0.5, -LUMA[1] / (2 * (1 - kr)), -kb / (2 * (1 - kr))]], device=device)

    def to_rgb(self, planes, height, width, clean=0.0):
        """`planes`: one frame of yuv420p10le, as int16, on the card; limited range.
        `clean`: how much of its color noise goes, 0 to 1."""
        size = height * width
        quarter = size // 4
        y = planes[:size].view(1, 1, height, width).float().sub_(64).div_(876)
        uv = planes[size:size + 2 * quarter].view(1, 2, height // 2, width // 2).float().sub_(512).div_(896)
        if clean > 0:
            uv = clean_color(uv, F.avg_pool2d(y, 2), clean)
        if self.beside:
            uv = F.interpolate(uv, size=(height, width // 2), mode="bilinear", align_corners=False)
            uv = torch.stack([uv, torch.lerp(uv, torch.cat([uv[..., 1:], uv[..., -1:]], -1), 0.5)], -1).flatten(-2)
        else:
            uv = F.interpolate(uv, size=(height, width), mode="bilinear", align_corners=False)
        return torch.einsum("cd,bdhw->bchw", self.back, torch.cat([y, uv], 1)).clamp_(0, 1)

    def to_p010(self, rgb):
        """Ready for the encoder: brightness, then color, in the upper 10 of 16 bits. BT.709."""
        yuv = torch.einsum("cd,bdhw->bchw", self.there, rgb)
        # A touch of noise below one step: smooth walls and skies get no bands.
        y = yuv[:, 0:1].mul(876).add_(64).add_(torch.rand_like(yuv[:, 0:1])).floor_().clamp_(64, 940)
        if self.beside:
            rows = F.avg_pool2d(yuv[:, 1:], (2, 1))
            uv = rows[..., ::2].mul(2).add_(rows[..., 1::2]).add_(torch.cat([rows[..., :1], rows[..., 1:-1:2]], -1)).div_(4)
        else:
            uv = F.avg_pool2d(yuv[:, 1:], 2)
        uv = uv.mul_(896).add_(512.5).floor_().clamp_(64, 960)
        joined = torch.cat([y.flatten(), uv[0].permute(1, 2, 0).flatten()])
        return joined.mul_(64).sub_(32768).to(torch.int16).bitwise_xor_(-32768)


# Color noise, and the wide rainbow ripples where a camera's pixels and a screen's nearly
# line up. The brightness follows neither, so the color is averaged ever further out over
# what the brightness shows as one surface. The AI took such blotches for something real:
# in the trials they opened an actor's closed eyes.
STEPS = (1, 3, 7)  # in pixels of the color planes
ONE_SURFACE = 0.05  # more of a step in brightness is another surface
ONE_COLOR = 0.05  # and so is more of a step in color


def clean_color(uv, light, amount):
    if fast(uv):
        return fast(uv).clean_color(uv, light, amount, STEPS, ONE_COLOR, ONE_SURFACE)
    h, w = uv.shape[-2:]
    x = torch.cat([uv.half().div_(ONE_COLOR), light.half().div_(ONE_SURFACE)], 1)
    for step in STEPS:
        near = F.unfold(F.pad(x, (2 * step,) * 4, mode="replicate"), 5, dilation=step).view(3, 25, h, w)
        apart = near - x[0].unsqueeze(1)
        weight = apart.mul_(apart).sum(0).neg_().exp_()
        x[0, :2] = near[:2].mul_(weight).sum(1).div_(weight.sum(0))
    return torch.lerp(uv, x[:, :2].float().mul_(ONE_COLOR), amount)


def resize(x, height, width):
    if x.shape[-2:] == (height, width):
        return x
    if x.shape[-1] > width:
        return F.interpolate(x, size=(height, width), mode="area")
    return F.interpolate(x, size=(height, width), mode="bicubic", align_corners=False).clamp(0, 1)


# ── Before the AI ───────────────────────────────────────────────────────────

LIGHT = 1.8  # veil.js
SPREAD = ((0.008, 0.4, 1), (0.025, 0.2, 2), (0.08, 0.1, 4), (0.25, 0.3, 8))  # scatter.js
SAMPLE = 240
GAIN = (-1.65, -0.42, 0.31)
LEAST_GAIN = 0.2
SHADOWS = (0.6, 0.1)  # how much they are lifted, and up to about where
BLACK = 0.008  # so close to it, it is black
SMALLEST = 1e-5
DARKEST = 0.02
CELLS = (36, 64)
FOLLOW_SCENE = 0.15
CUT = 0.22
HIGHLIGHTS = 0.72  # from here on they are pressed together, so that none is lost at white
MOST_WHITE = 1.15  # what is brighter still is a lamp, and may be white
CORE = 2.0
LEAST_NOISE = 0.004
MUCH_NOISE = 0.01
PULSE = (0.05, 0.14)
FOLLOW = 0.1
REACH = 3
# One of every two spots that lie opposite each other.
AROUND = [(x, y) for y in (0, 1, 3) for x in (-3, -1, 0, 1, 3) if (y, x) > (0, 0)]


def smoothstep(low, high, x):
    t = ((x - low) / (high - low)).clamp(0, 1)
    return t * t * (3 - 2 * t)


def onto(corners):
    """The flat map that lays the unit square on four corners."""
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = corners
    dx, dy = x0 - x1 + x2 - x3, y0 - y1 + y2 - y3
    over = (x1 - x2) * (y3 - y2) - (x3 - x2) * (y1 - y2)
    g = (dx * (y3 - y2) - (x3 - x2) * dy) / over
    h = ((x1 - x2) * dy - dx * (y1 - y2)) / over
    return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h]


def around_small(light):
    """The light around every spot, as the lens spreads it. Beyond the picture it is dark.
    So wide a blur has nothing small in it: SAMPLE across is enough."""
    h, w = light.shape[-2:]
    small = F.interpolate(light, size=(max(8, round(SAMPLE * h / w)), SAMPLE), mode="area")
    total = 0
    for far, share, less in SPREAD:
        x = F.avg_pool2d(small, less, ceil_mode=True, count_include_pad=False) if less > 1 else small
        x = blur(x.transpose(0, 1), far * SAMPLE / less, edge="constant").transpose(0, 1)
        if less > 1:
            x = F.interpolate(x, scale_factor=less, mode="bilinear", align_corners=False)[:, :, : small.shape[-2], : small.shape[-1]]
        total = total + share * x
    return total


def wider(x, size):
    return F.interpolate(x, size=size, mode="bilinear", align_corners=False)


def around(light):
    """The same, as large as the picture."""
    return wider(around_small(light), light.shape[-2:])


def how_near(dx, dy):
    return math.exp(-0.12 * (dx * dx + dy * dy))


def alike(x, light, steep):
    """The average of every spot's surroundings, of what is as light as it is. How alike
    two spots are is the same seen from either one: it is worked out once for both."""
    if fast(x):
        return fast(x).alike(x, light, steep, AROUND, how_near)
    h, w = x.shape[-2:]
    r = REACH
    wide, near = F.pad(x, (r,) * 4, mode="replicate"), F.pad(light, (r,) * 4, mode="replicate")
    total, mean = torch.ones_like(light), x.clone()
    for dx, dy in AROUND:
        share = how_near(dx, dy)
        left, right = max(dx, 0), max(-dx, 0)
        k = near[:, :, r - dy:r + h, r - left:r + w + right] - near[:, :, r:r + h + dy, r - left + dx:r + w + right + dx]
        k.mul_(k).mul_(-steep).exp_()
        there, back = k[:, :, dy:, left:left + w], k[:, :, :h, left - dx:left - dx + w]
        mean.addcmul_(there, wide[:, :, r + dy:r + dy + h, r + dx:r + dx + w], value=share)
        mean.addcmul_(back, wide[:, :, r - dy:r - dy + h, r - dx:r - dx + w], value=share)
        total.add_(there, alpha=share).add_(back, alpha=share)
    return mean.div_(total)


class Correction:
    def __init__(self, study, height, width, device):
        self.device = device
        grade = (study or {}).get("grade")
        look = (study or {}).get("look") or {}
        self.need = float(look.get("need", 0.6))
        self.scatter = float((grade or {}).get("scatter", 0))
        self.cut = float((grade or {}).get("cut", 0))
        self.veil = grade["veil"] if grade and grade["veil"]["share"] > 0 else None
        self.color = None
        if grade and not (grade["saturation"] == 1 and grade["range"] == 1 and all(v == 1 for v in grade["white"] + grade["gamma"])):
            of = lambda values: torch.tensor(values, device=device, dtype=torch.float32).view(1, 3, 1, 1)
            self.color = (of(grade["white"]), float(grade["range"]), of(grade["gamma"]), float(grade["saturation"]))
            brightest = (1 + (1 / grade["range"] - 1) * 1.2) / min(grade["white"])
            self.most = min(MOST_WHITE, max(1.0, *(brightest ** value for value in grade["gamma"])))
        self.luma = torch.tensor(LUMA, device=device).view(3, 1, 1)
        self.grid = None
        screen = look.get("screen")
        if screen:
            a = onto(screen["corners"])
            y, x = torch.meshgrid((torch.arange(height, device=device) + 0.5) / height, (torch.arange(width, device=device) + 0.5) / width, indexing="ij")
            under = a[6] * x + a[7] * y + 1
            self.grid = torch.stack([(a[0] * x + a[1] * y + a[2]) / under * 2 - 1, (a[3] * x + a[4] * y + a[5]) / under * 2 - 1], -1)[None]
        self.held = None
        self.scene = None
        self.last = None

    @torch.no_grad()
    def __call__(self, x):
        if self.need > 0:
            x = self.steady(x)
        if self.grid is not None:
            x = F.grid_sample(x, self.grid, mode="bicubic", padding_mode="border", align_corners=False).clamp(0, 1)
        if self.veil is not None:
            return self.unveil(x)
        return self.correct(x) if self.color is not None else x

    def steady(self, x):
        mean = luma(x).mean().clamp_min(0.002)
        if self.held is None:
            self.held = mean
        else:
            own = smoothstep(*PULSE, (mean / self.held - 1).abs())
            self.held = torch.lerp(self.held, mean, FOLLOW + (1 - FOLLOW) * own)
        return (x * (self.held / mean)).clamp(0, 1)

    def unveil(self, x):
        """Glow and veil off, and what `correct` does, in one go."""
        # Where something had been cut off, there is less than nothing without the glow:
        # that is this scene's black, and goes back.
        glow = around_small(x**LIGHT) if self.scatter > 0 else None
        cells = (F.adaptive_avg_pool2d(x, CELLS) ** LIGHT - (0 if glow is None else self.scatter * wider(glow, CELLS)))[0] / (1 - self.scatter)
        small = F.adaptive_avg_pool2d(luma(x), (9, 16)).flatten()
        found = cells.flatten(1).sort(1).values[:, int(DARKEST * CELLS[0] * CELLS[1])]
        weights = self.luma.flatten()
        found = (found * (float(self.veil["most"]) / (found @ weights).clamp_min(SMALLEST)).clamp_max(1)).clamp_min(-self.cut)
        light = ((cells - found.view(3, 1, 1)).clamp_min(0) * self.luma).sum(0).mean()
        base, by_veil, by_light = GAIN
        gain = torch.exp(base + by_veil * torch.log((found @ weights).clamp_min(SMALLEST)) + by_light * torch.log(light.clamp_min(SMALLEST))).clamp(LEAST_GAIN, 1)
        now = torch.cat([found, gain[None]])
        if self.scene is None:
            self.scene = now
        else:
            cut = (small - self.last).abs().sum() > CUT * (small.sum() + 2)
            self.scene = torch.where(cut, now, torch.lerp(self.scene, now, FOLLOW_SCENE))
        self.last = small
        share = float(self.veil["share"])
        veil, gain = self.scene[:3].view(1, 3, 1, 1) * share, self.scene[3] ** share

        # Around the veil's own level noise would come out as black specks: there, only
        # what stands out from its surroundings by more than the noise is kept.
        l = luma(x)
        noise = self.noise(l)
        noise, much = torch.stack([noise, smoothstep(LEAST_NOISE * 1.5, MUCH_NOISE, noise)]).tolist()
        mean = alike(x, l, 1 / (0.03 + 2.5 * noise) ** 2) if much > 0 else None
        calm = CORE * CORE * noise * noise * much
        if fast(x):
            numbers = [torch.tensor([share, self.scatter], device=x.device), gain.view(1), veil.flatten()]
            if self.color is not None:
                white, span, gamma, saturation = self.color
                numbers += [torch.tensor([span, saturation, self.most], device=x.device), white.flatten(), gamma.flatten()]
            return fast(x).tone(x, mean, calm, glow, torch.cat(numbers))
        if mean is not None:
            d = x - mean
            q = d * d
            x = mean.addcmul_(d, q / (q + calm + 1e-9))
        glow = 0 if glow is None else self.scatter * wider(glow, x.shape[-2:])
        x = (((x.clamp_min(0) ** LIGHT - glow) / (1 - self.scatter) - veil).clamp_min(0) * gain).clamp_max(1) ** (1 / LIGHT)
        # What was faint beside the veil is too dark without it, but black is black.
        x = x * (1 + share * SHADOWS[0] * torch.exp(-luma(x) / SHADOWS[1]))
        light = luma(x)
        x = x * light / (light + share * BLACK * (1 - light).clamp_min(0) + 1e-6)
        return self.correct(x) if self.color is not None else x

    @staticmethod
    def noise(l):
        """How much noise there is, from the calmest parts of the picture."""
        rough = l - F.avg_pool2d(F.pad(l, (1, 1, 1, 1), mode="replicate"), 3, 1)
        blocks = F.avg_pool2d(rough * rough, 16).flatten()
        return (blocks.kthvalue(max(1, blocks.numel() // 4)).values.sqrt() * 1.06).clamp_min(LEAST_NOISE)

    def correct(self, x):
        white, span, gamma, saturation = self.color
        x = x / white
        x = (x * (1 + (1 / span - 1) * (x.amax(1, True) / span).clamp_max(1.2))).clamp(0, 1.35) ** gamma
        l = luma(x)
        x = l + (x - l) * saturation
        x = torch.where(x <= 1, torch.lerp(x, x * x * (3 - 2 * x), 0.05), x)
        # The brightest this copy can become is white, and all below keeps its distance:
        # cut off instead, curtains and clouds would be white areas.
        steep = (self.most - HIGHLIGHTS) / (1 - HIGHLIGHTS)
        over = ((x - HIGHLIGHTS) / (self.most - HIGHLIGHTS)).clamp(0, 1)
        return x.clamp(0, HIGHLIGHTS) + (1 - HIGHLIGHTS) * steep * over / (1 + (steep - 1) * over)


# Lines finer than the small picture the AI starts from can show: an old screen in the
# film, a fence far away. Made smaller, they become broad stripes that aren't there, and
# the AI draws those out; at full size it takes them for stripes itself. So it gets a
# picture without them, and they go back in afterwards. How much finer drawing there is than it can show, against what
# it can: over 200 on such a screen, 3 at most on hair, edges and lights.
LINES = (6, 25)
FINER = 0.55  # of the small picture's pixels: what is finer than that it can't show


def fine_lines(x, size):
    """Where there are such lines, 0 to 1, in a picture of `size`, and this one without them."""
    l = luma(x)
    small = lambda y: F.interpolate(y, size=size, mode="area")
    high = l - blur(l, FINER * x.shape[-1] / size[1])
    drawn = small(l - high)
    drawn = drawn - blur(drawn, 1.5)
    where = smoothstep(*LINES, blur(small(high * high), 4) / (blur(drawn * drawn, 4) + 1))
    return where, x - F.interpolate(where, size=x.shape[-2:], mode="bilinear", align_corners=False) * high


def with_lines(made, copy, where, scale):
    """The copy's own lines instead of whatever the AI made of them. `scale`: how many
    times larger than the small picture this is."""
    where = F.interpolate(where, size=made.shape[-2:], mode="bilinear", align_corners=False)
    return torch.lerp(made, blur_all(made, FINER * scale) + copy - blur_all(copy, FINER * scale), where).clamp(0, 1)


# ── After the AI ────────────────────────────────────────────────────────────


def blur(x, sigma, edge="replicate"):
    reach = max(1, int(3 * sigma + 0.5))
    at = torch.arange(-reach, reach + 1, device=x.device, dtype=x.dtype)
    k = torch.exp(-at * at / (2 * sigma * sigma))
    k = k / k.sum()
    return F.conv2d(F.conv2d(F.pad(x, (reach,) * 4, mode=edge), k.view(1, 1, 1, -1)), k.view(1, 1, -1, 1))


def strength(x, sigma):
    """How strong something is around each spot; worked out at a quarter of the size."""
    small = F.avg_pool2d(x, 4, ceil_mode=True, count_include_pad=False)
    return F.interpolate(blur(small, sigma / 4), size=x.shape[-2:], mode="bilinear", align_corners=False)


def blur_all(x, sigma):
    b, c, h, w = x.shape
    return blur(x.reshape(b * c, 1, h, w), sigma).view(b, c, h, w)


def soft(x, sigma):
    """A wide blur, worked out at a quarter of the size."""
    small = F.avg_pool2d(x, 4, ceil_mode=True, count_include_pad=False)
    return F.interpolate(blur_all(small, sigma / 4), size=x.shape[-2:], mode="bilinear", align_corners=False)


@torch.no_grad()
def own_color(made, copy):
    """The AI drifts in color, most of all in fast scenes, and lifts what is black: broadly,
    color and light are the copy's."""
    off = copy - made
    light = luma(off)
    broad = F.avg_pool2d(light, 16, ceil_mode=True, count_include_pad=False)
    broad = F.interpolate(blur_all(broad, 2.5), size=light.shape[-2:], mode="bilinear", align_corners=False)
    return made + soft(off - light, 12) + broad


SIZES = (1.15, 2.6, 5.6)  # of detail, in pixels of a picture 1920 wide
SHARE = (0.7, 0.56)  # of the copy's own detail, at most


@torch.no_grad()
def own_detail(made, copy):
    """The copy's own detail back into the AI's picture: only where the two agree, and
    never where it is mostly noise. Trials: closer to the real film at every size of
    detail up to 840 pixels wide, and less flicker."""
    scale = made.shape[-1] / 1920
    sizes = [s * scale for s in SIZES]
    a, r = luma(made) * 255, luma(copy) * 255
    if fast(made):
        return fast(made).own_detail(made, a, r, sizes, SHARE, 6 * scale, blur)
    soft_a, soft_r = [blur(a, s) for s in sizes], [blur(r, s) for s in sizes]
    fine_a, fine_r = a - soft_a[0], r - soft_r[0]
    # At the finest size there is nothing true in such a copy: much more there than the
    # AI made is noise.
    quiet = (1.6 - torch.sqrt(strength(fine_r * fine_r, 6 * scale) / (strength(fine_a * fine_a, 6 * scale) + 0.6))).clamp(0, 1)
    change = 0
    for i, share in enumerate(SHARE):
        x, y = soft_a[i] - soft_a[i + 1], soft_r[i] - soft_r[i + 1]
        s = sizes[i + 1] * 2.2
        xx, yy, xy = strength(x * x, s) + 0.05, strength(y * y, s) + 0.05, strength(x * y, s)
        weight = share * ((xy / torch.sqrt(xx * yy) - 0.35) / 0.35).clamp(0, 1) * quiet
        mixed = (1 - weight) * x + weight * y * torch.sqrt((xx / yy).clamp(0.25, 6))
        change = change + mixed * torch.sqrt((xx / (strength(mixed * mixed, s) + 0.05)).clamp(1, 1.6)) - x
    return (made + change / 255).clamp(0, 1)
