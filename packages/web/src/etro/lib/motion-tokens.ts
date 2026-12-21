// Etro's motion tokens. Do not edit.
export type Paradigm = "calm" | "balanced" | "expressive" | "reduced";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
export type Purpose = "press" | "toggle" | "track" | "follow" | "reveal" | "present" | "settle" | "drift";
/** Kinetic hairline's moves, each a spring named by what it does. */
export type Kinetic = "strike" | "release" | "glide" | "trail" | "unfold" | "present" | "morph" | "roll";
/** A spring with physics of its own: a job or a move. */
export type BaseSpring = Purpose | Kinetic;
/** @deprecated Name a spring by its move or its job. */
export type LegacySpring = "snap" | "calm" | "crystal" | "chaos" | "ether";
export type SpringName = BaseSpring | LegacySpring;
export type MoveName = "reveal" | "present" | "arrive" | "seat";
export type SpringConfig = { stiffness: number; dampingRatio: number; mass: number };
export type SpringTransition =
  | { type: "spring"; stiffness: number; damping: number; mass: number }
  | { duration: 0; opacity?: { duration: number; ease: "linear" } };

export const DEFAULT_PARADIGM: Paradigm = "balanced";
export const PURPOSES: readonly Purpose[] = ["press","toggle","track","follow","reveal","present","settle","drift"];
export const KINETIC: readonly Kinetic[] = ["strike","release","glide","trail","unfold","present","morph","roll"];
export const BASE_SPRINGS: readonly BaseSpring[] = ["press","toggle","track","follow","reveal","present","settle","drift","strike","release","glide","trail","unfold","morph","roll"];

/** @deprecated The purpose each mood name now stands for. */
export const SPRING_ALIASES: Record<LegacySpring, Purpose> = {
  "snap": "press",
  "crystal": "reveal",
  "calm": "present",
  "chaos": "toggle",
  "ether": "drift"
};

/** Settle budget per spring in ms: the time until it is within 0.5% of rest. Drift is unbudgeted. */
export const SPRING_BUDGETS: Record<BaseSpring, number | null> = {
  "press": 360,
  "toggle": 360,
  "track": 360,
  "follow": 160,
  "reveal": 360,
  "present": 360,
  "settle": 360,
  "drift": null,
  "strike": 360,
  "release": 360,
  "glide": 360,
  "trail": 360,
  "unfold": 360,
  "morph": 360,
  "roll": 360
};

/** Spring physics per name in each paradigm, aliases included. Null when reduced motion fades or jumps instead. */
export const PARADIGM_SPRINGS: Record<Paradigm, Record<SpringName, SpringConfig | null>> = {
  "calm": {
    "press": {
      "stiffness": 1500,
      "dampingRatio": 1,
      "mass": 1
    },
    "toggle": {
      "stiffness": 600,
      "dampingRatio": 1,
      "mass": 1
    },
    "track": {
      "stiffness": 600,
      "dampingRatio": 1,
      "mass": 1
    },
    "follow": {
      "stiffness": 2800,
      "dampingRatio": 1,
      "mass": 1
    },
    "reveal": {
      "stiffness": 750,
      "dampingRatio": 1,
      "mass": 1
    },
    "present": {
      "stiffness": 490,
      "dampingRatio": 1,
      "mass": 1
    },
    "settle": {
      "stiffness": 660,
      "dampingRatio": 1,
      "mass": 1
    },
    "drift": {
      "stiffness": 100,
      "dampingRatio": 1,
      "mass": 1
    },
    "strike": {
      "stiffness": 1500,
      "dampingRatio": 1,
      "mass": 1
    },
    "release": {
      "stiffness": 430,
      "dampingRatio": 1,
      "mass": 1
    },
    "glide": {
      "stiffness": 600,
      "dampingRatio": 1,
      "mass": 1
    },
    "trail": {
      "stiffness": 520,
      "dampingRatio": 1,
      "mass": 1
    },
    "unfold": {
      "stiffness": 750,
      "dampingRatio": 1,
      "mass": 1
    },
    "morph": {
      "stiffness": 660,
      "dampingRatio": 1,
      "mass": 1
    },
    "roll": {
      "stiffness": 740,
      "dampingRatio": 1,
      "mass": 1
    },
    "snap": {
      "stiffness": 1500,
      "dampingRatio": 1,
      "mass": 1
    },
    "calm": {
      "stiffness": 490,
      "dampingRatio": 1,
      "mass": 1
    },
    "crystal": {
      "stiffness": 750,
      "dampingRatio": 1,
      "mass": 1
    },
    "chaos": {
      "stiffness": 600,
      "dampingRatio": 1,
      "mass": 1
    },
    "ether": {
      "stiffness": 100,
      "dampingRatio": 1,
      "mass": 1
    }
  },
  "balanced": {
    "press": {
      "stiffness": 1500,
      "dampingRatio": 1,
      "mass": 1
    },
    "toggle": {
      "stiffness": 560,
      "dampingRatio": 0.76,
      "mass": 1
    },
    "track": {
      "stiffness": 560,
      "dampingRatio": 0.76,
      "mass": 1
    },
    "follow": {
      "stiffness": 2800,
      "dampingRatio": 1,
      "mass": 1
    },
    "reveal": {
      "stiffness": 700,
      "dampingRatio": 0.8,
      "mass": 1
    },
    "present": {
      "stiffness": 420,
      "dampingRatio": 0.84,
      "mass": 1
    },
    "settle": {
      "stiffness": 620,
      "dampingRatio": 0.8,
      "mass": 1
    },
    "drift": {
      "stiffness": 120,
      "dampingRatio": 1,
      "mass": 1
    },
    "strike": {
      "stiffness": 1500,
      "dampingRatio": 1,
      "mass": 1
    },
    "release": {
      "stiffness": 620,
      "dampingRatio": 0.62,
      "mass": 1
    },
    "glide": {
      "stiffness": 560,
      "dampingRatio": 0.76,
      "mass": 1
    },
    "trail": {
      "stiffness": 320,
      "dampingRatio": 0.92,
      "mass": 1
    },
    "unfold": {
      "stiffness": 700,
      "dampingRatio": 0.8,
      "mass": 1
    },
    "morph": {
      "stiffness": 620,
      "dampingRatio": 0.8,
      "mass": 1
    },
    "roll": {
      "stiffness": 520,
      "dampingRatio": 0.86,
      "mass": 1
    },
    "snap": {
      "stiffness": 1500,
      "dampingRatio": 1,
      "mass": 1
    },
    "calm": {
      "stiffness": 420,
      "dampingRatio": 0.84,
      "mass": 1
    },
    "crystal": {
      "stiffness": 700,
      "dampingRatio": 0.8,
      "mass": 1
    },
    "chaos": {
      "stiffness": 560,
      "dampingRatio": 0.76,
      "mass": 1
    },
    "ether": {
      "stiffness": 120,
      "dampingRatio": 1,
      "mass": 1
    }
  },
  "expressive": {
    "press": {
      "stiffness": 820,
      "dampingRatio": 0.9,
      "mass": 1
    },
    "toggle": {
      "stiffness": 500,
      "dampingRatio": 0.66,
      "mass": 1
    },
    "track": {
      "stiffness": 500,
      "dampingRatio": 0.66,
      "mass": 1
    },
    "follow": {
      "stiffness": 2800,
      "dampingRatio": 1,
      "mass": 1
    },
    "reveal": {
      "stiffness": 660,
      "dampingRatio": 0.7,
      "mass": 1
    },
    "present": {
      "stiffness": 450,
      "dampingRatio": 0.74,
      "mass": 1
    },
    "settle": {
      "stiffness": 590,
      "dampingRatio": 0.7,
      "mass": 1
    },
    "drift": {
      "stiffness": 140,
      "dampingRatio": 0.85,
      "mass": 1
    },
    "strike": {
      "stiffness": 820,
      "dampingRatio": 0.9,
      "mass": 1
    },
    "release": {
      "stiffness": 660,
      "dampingRatio": 0.52,
      "mass": 1
    },
    "glide": {
      "stiffness": 500,
      "dampingRatio": 0.66,
      "mass": 1
    },
    "trail": {
      "stiffness": 480,
      "dampingRatio": 0.82,
      "mass": 1
    },
    "unfold": {
      "stiffness": 660,
      "dampingRatio": 0.7,
      "mass": 1
    },
    "morph": {
      "stiffness": 590,
      "dampingRatio": 0.7,
      "mass": 1
    },
    "roll": {
      "stiffness": 700,
      "dampingRatio": 0.76,
      "mass": 1
    },
    "snap": {
      "stiffness": 820,
      "dampingRatio": 0.9,
      "mass": 1
    },
    "calm": {
      "stiffness": 450,
      "dampingRatio": 0.74,
      "mass": 1
    },
    "crystal": {
      "stiffness": 660,
      "dampingRatio": 0.7,
      "mass": 1
    },
    "chaos": {
      "stiffness": 500,
      "dampingRatio": 0.66,
      "mass": 1
    },
    "ether": {
      "stiffness": 140,
      "dampingRatio": 0.85,
      "mass": 1
    }
  },
  "reduced": {
    "press": null,
    "toggle": null,
    "track": null,
    "follow": null,
    "reveal": null,
    "present": null,
    "settle": null,
    "drift": null,
    "strike": null,
    "release": null,
    "glide": null,
    "trail": null,
    "unfold": null,
    "morph": null,
    "roll": null,
    "snap": null,
    "calm": null,
    "crystal": null,
    "chaos": null,
    "ether": null
  }
};

/** The motion/react transition for each job and move in each paradigm. */
export const SPRING_TRANSITIONS: Record<Paradigm, Record<BaseSpring, SpringTransition>> = {
  "calm": {
    "press": {
      "type": "spring",
      "stiffness": 1500,
      "damping": 77.4597,
      "mass": 1
    },
    "toggle": {
      "type": "spring",
      "stiffness": 600,
      "damping": 48.9898,
      "mass": 1
    },
    "track": {
      "type": "spring",
      "stiffness": 600,
      "damping": 48.9898,
      "mass": 1
    },
    "follow": {
      "type": "spring",
      "stiffness": 2800,
      "damping": 105.8301,
      "mass": 1
    },
    "reveal": {
      "type": "spring",
      "stiffness": 750,
      "damping": 54.7723,
      "mass": 1
    },
    "present": {
      "type": "spring",
      "stiffness": 490,
      "damping": 44.2719,
      "mass": 1
    },
    "settle": {
      "type": "spring",
      "stiffness": 660,
      "damping": 51.3809,
      "mass": 1
    },
    "drift": {
      "type": "spring",
      "stiffness": 100,
      "damping": 20,
      "mass": 1
    },
    "strike": {
      "type": "spring",
      "stiffness": 1500,
      "damping": 77.4597,
      "mass": 1
    },
    "release": {
      "type": "spring",
      "stiffness": 430,
      "damping": 41.4729,
      "mass": 1
    },
    "glide": {
      "type": "spring",
      "stiffness": 600,
      "damping": 48.9898,
      "mass": 1
    },
    "trail": {
      "type": "spring",
      "stiffness": 520,
      "damping": 45.607,
      "mass": 1
    },
    "unfold": {
      "type": "spring",
      "stiffness": 750,
      "damping": 54.7723,
      "mass": 1
    },
    "morph": {
      "type": "spring",
      "stiffness": 660,
      "damping": 51.3809,
      "mass": 1
    },
    "roll": {
      "type": "spring",
      "stiffness": 740,
      "damping": 54.4059,
      "mass": 1
    }
  },
  "balanced": {
    "press": {
      "type": "spring",
      "stiffness": 1500,
      "damping": 77.4597,
      "mass": 1
    },
    "toggle": {
      "type": "spring",
      "stiffness": 560,
      "damping": 35.9698,
      "mass": 1
    },
    "track": {
      "type": "spring",
      "stiffness": 560,
      "damping": 35.9698,
      "mass": 1
    },
    "follow": {
      "type": "spring",
      "stiffness": 2800,
      "damping": 105.8301,
      "mass": 1
    },
    "reveal": {
      "type": "spring",
      "stiffness": 700,
      "damping": 42.332,
      "mass": 1
    },
    "present": {
      "type": "spring",
      "stiffness": 420,
      "damping": 34.4298,
      "mass": 1
    },
    "settle": {
      "type": "spring",
      "stiffness": 620,
      "damping": 39.8397,
      "mass": 1
    },
    "drift": {
      "type": "spring",
      "stiffness": 120,
      "damping": 21.9089,
      "mass": 1
    },
    "strike": {
      "type": "spring",
      "stiffness": 1500,
      "damping": 77.4597,
      "mass": 1
    },
    "release": {
      "type": "spring",
      "stiffness": 620,
      "damping": 30.8758,
      "mass": 1
    },
    "glide": {
      "type": "spring",
      "stiffness": 560,
      "damping": 35.9698,
      "mass": 1
    },
    "trail": {
      "type": "spring",
      "stiffness": 320,
      "damping": 32.9149,
      "mass": 1
    },
    "unfold": {
      "type": "spring",
      "stiffness": 700,
      "damping": 42.332,
      "mass": 1
    },
    "morph": {
      "type": "spring",
      "stiffness": 620,
      "damping": 39.8397,
      "mass": 1
    },
    "roll": {
      "type": "spring",
      "stiffness": 520,
      "damping": 39.222,
      "mass": 1
    }
  },
  "expressive": {
    "press": {
      "type": "spring",
      "stiffness": 820,
      "damping": 51.5442,
      "mass": 1
    },
    "toggle": {
      "type": "spring",
      "stiffness": 500,
      "damping": 29.5161,
      "mass": 1
    },
    "track": {
      "type": "spring",
      "stiffness": 500,
      "damping": 29.5161,
      "mass": 1
    },
    "follow": {
      "type": "spring",
      "stiffness": 2800,
      "damping": 105.8301,
      "mass": 1
    },
    "reveal": {
      "type": "spring",
      "stiffness": 660,
      "damping": 35.9667,
      "mass": 1
    },
    "present": {
      "type": "spring",
      "stiffness": 450,
      "damping": 31.3955,
      "mass": 1
    },
    "settle": {
      "type": "spring",
      "stiffness": 590,
      "damping": 34.0059,
      "mass": 1
    },
    "drift": {
      "type": "spring",
      "stiffness": 140,
      "damping": 20.1147,
      "mass": 1
    },
    "strike": {
      "type": "spring",
      "stiffness": 820,
      "damping": 51.5442,
      "mass": 1
    },
    "release": {
      "type": "spring",
      "stiffness": 660,
      "damping": 26.7181,
      "mass": 1
    },
    "glide": {
      "type": "spring",
      "stiffness": 500,
      "damping": 29.5161,
      "mass": 1
    },
    "trail": {
      "type": "spring",
      "stiffness": 480,
      "damping": 35.9306,
      "mass": 1
    },
    "unfold": {
      "type": "spring",
      "stiffness": 660,
      "damping": 35.9667,
      "mass": 1
    },
    "morph": {
      "type": "spring",
      "stiffness": 590,
      "damping": 34.0059,
      "mass": 1
    },
    "roll": {
      "type": "spring",
      "stiffness": 700,
      "damping": 40.2154,
      "mass": 1
    }
  },
  "reduced": {
    "press": {
      "duration": 0
    },
    "toggle": {
      "duration": 0
    },
    "track": {
      "duration": 0
    },
    "follow": {
      "duration": 0
    },
    "reveal": {
      "duration": 0,
      "opacity": {
        "duration": 0.12,
        "ease": "linear"
      }
    },
    "present": {
      "duration": 0,
      "opacity": {
        "duration": 0.12,
        "ease": "linear"
      }
    },
    "settle": {
      "duration": 0
    },
    "drift": {
      "duration": 0
    },
    "strike": {
      "duration": 0
    },
    "release": {
      "duration": 0
    },
    "glide": {
      "duration": 0
    },
    "trail": {
      "duration": 0
    },
    "unfold": {
      "duration": 0,
      "opacity": {
        "duration": 0.12,
        "ease": "linear"
      }
    },
    "morph": {
      "duration": 0
    },
    "roll": {
      "duration": 0
    }
  }
};

/** Measured settle time per job and move in each paradigm, in ms. */
export const SPRING_SETTLE_MS: Record<Paradigm, Record<BaseSpring, number>> = {
  "calm": {
    "press": 192,
    "toggle": 304,
    "track": 304,
    "follow": 141,
    "reveal": 272,
    "present": 336,
    "settle": 290,
    "drift": 744,
    "strike": 192,
    "release": 359,
    "glide": 304,
    "trail": 326,
    "unfold": 272,
    "morph": 290,
    "roll": 274
  },
  "balanced": {
    "press": 192,
    "toggle": 305,
    "track": 305,
    "follow": 141,
    "reveal": 273,
    "present": 340,
    "settle": 290,
    "drift": 679,
    "strike": 192,
    "release": 359,
    "glide": 305,
    "trail": 328,
    "unfold": 273,
    "morph": 290,
    "roll": 274
  },
  "expressive": {
    "press": 192,
    "toggle": 304,
    "track": 304,
    "follow": 141,
    "reveal": 273,
    "present": 338,
    "settle": 288,
    "drift": 573,
    "strike": 192,
    "release": 359,
    "glide": 304,
    "trail": 327,
    "unfold": 273,
    "morph": 288,
    "roll": 273
  },
  "reduced": {
    "press": 0,
    "toggle": 0,
    "track": 0,
    "follow": 0,
    "reveal": 120,
    "present": 120,
    "settle": 0,
    "drift": 0,
    "strike": 0,
    "release": 0,
    "glide": 0,
    "trail": 0,
    "unfold": 120,
    "morph": 0,
    "roll": 0
  }
};

/** Kinetic hairline's plain timings in ms: exit, fade, trace (the hairline), lag, draw (the ring), lap and toast. */
export const KINETIC_DURATIONS = {
  "exit": 120,
  "fade": 150,
  "trace": 200,
  "lag": 110,
  "draw": 280,
  "lap": 1400,
  "toast": 6000
} as const;

/** Distances a move travels, in px. Reduced motion travels none. */
export const KINETIC_TRAVEL = {
  "nudge": 2,
  "step": 6,
  "panel": 14,
  "arrive": 28
} as const;

/** Scales: a press, a 16px control's press, a row's and a card's, a popup's first frame, and each toast behind. */
export const KINETIC_SHAPE = {
  "press": 0.965,
  "pressSmall": 0.88,
  "pressRow": 0.985,
  "pressCard": 0.99,
  "enter": 0.94,
  "recede": 0.05
} as const;

/** Entrance and exit durations of the shared moves, in ms. */
export const MOVE_DURATIONS: Record<Paradigm, Record<MoveName, { enter: number; exit: number }>> = {
  "calm": {
    "reveal": {
      "enter": 272,
      "exit": 120
    },
    "present": {
      "enter": 336,
      "exit": 200
    },
    "arrive": {
      "enter": 290,
      "exit": 120
    },
    "seat": {
      "enter": 304,
      "exit": 0
    }
  },
  "balanced": {
    "reveal": {
      "enter": 273,
      "exit": 120
    },
    "present": {
      "enter": 340,
      "exit": 200
    },
    "arrive": {
      "enter": 290,
      "exit": 120
    },
    "seat": {
      "enter": 305,
      "exit": 0
    }
  },
  "expressive": {
    "reveal": {
      "enter": 273,
      "exit": 120
    },
    "present": {
      "enter": 338,
      "exit": 200
    },
    "arrive": {
      "enter": 288,
      "exit": 120
    },
    "seat": {
      "enter": 304,
      "exit": 0
    }
  },
  "reduced": {
    "reveal": {
      "enter": 120,
      "exit": 120
    },
    "present": {
      "enter": 120,
      "exit": 120
    },
    "arrive": {
      "enter": 120,
      "exit": 120
    },
    "seat": {
      "enter": 0,
      "exit": 0
    }
  }
};

export const EASE_EXIT = [0.3,0,0.8,0.15] as const;

export const PARADIGM_TOKENS = {
  "calm": {
    "durations": {
      "instant": 75,
      "fast": 120,
      "base": 180,
      "moderate": 240,
      "slow": 320
    },
    "travel": {
      "xs": 1,
      "sm": 2,
      "md": 4,
      "lg": 8
    },
    "scale": {
      "enter": 0.97,
      "press": 0.98
    },
    "fxIntensity": 0.5,
    "ambientSpeed": 0.5,
    "blurIn": 0
  },
  "balanced": {
    "durations": {
      "instant": 75,
      "fast": 120,
      "base": 180,
      "moderate": 240,
      "slow": 320
    },
    "travel": {
      "xs": 2,
      "sm": 4,
      "md": 8,
      "lg": 16
    },
    "scale": {
      "enter": 0.94,
      "press": 0.965
    },
    "fxIntensity": 0.8,
    "ambientSpeed": 1,
    "blurIn": 0
  },
  "expressive": {
    "durations": {
      "instant": 90,
      "fast": 140,
      "base": 200,
      "moderate": 280,
      "slow": 380
    },
    "travel": {
      "xs": 3,
      "sm": 6,
      "md": 12,
      "lg": 24
    },
    "scale": {
      "enter": 0.92,
      "press": 0.955
    },
    "fxIntensity": 1,
    "ambientSpeed": 1.4,
    "blurIn": 0
  },
  "reduced": {
    "durations": {
      "instant": 0,
      "fast": 120,
      "base": 120,
      "moderate": 120,
      "slow": 120
    },
    "travel": {
      "xs": 0,
      "sm": 0,
      "md": 0,
      "lg": 0
    },
    "scale": {
      "enter": 1,
      "press": 1
    },
    "fxIntensity": 0,
    "ambientSpeed": 0,
    "blurIn": 0
  }
} as const;

/**
 * A wait, counted in breaths: how long one breath lasts in ms, how fast it runs in each phase, and how many whole
 * breaths a phase lasts. Each phase breathes slower than the one before.
 */
export const WAIT = {
  "breathMs": 2400,
  "rate": {
    "working": 1,
    "still": 0.72,
    "long": 0.5
  },
  "breaths": {
    "working": 2,
    "still": 3
  }
} as const;
export type WaitPhase = "working" | "still" | "long";

/** When a wait speaks up, in ms from its start: after whole breaths, at each phase's own rate. */
export const WAIT_THRESHOLDS = {
  "still": 4800,
  "long": 14800
} as const;
