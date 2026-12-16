/* AUTO-GENERATED FROM shared/icons/lindo-icons.json BY scripts/sync-shared-icons.py */
/* Single source of truth shared 1:1 with composeApp/.../ui/components/LinDoIcons.kt */
import React from "react";

export interface LinDoIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'children'> {
  size?: number | string;
  title?: string;
}

interface IconPathSpec {
  d: string;
  fill: string;
  fillOpacity?: number;
  fillRule?: "nonzero" | "evenodd";
  clipRule?: "nonzero" | "evenodd";
  stroke: string;
  strokeWidth?: number;
  strokeLinecap?: "round" | "butt" | "square";
  strokeLinejoin?: "round" | "miter" | "bevel";
  transform?: string;
}

interface IconDef {
  viewBox: string;
  category: string;
  paths: readonly IconPathSpec[];
}

export const LINDO_ICON_DEFS = {
  "Home": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 10.2 L12 3 L21 10.2 V20 C21 20.55 20.55 21 20 21 H4 C3.45 21 3 20.55 3 20 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M9.5 21 V14.5 C9.5 13.95 9.95 13.5 10.5 13.5 H13.5 C14.05 13.5 14.5 13.95 14.5 14.5 V21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "HomeSelected": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 10.2 L12 3 L21 10.2 V20 C21 20.55 20.55 21 20 21 H4 C3.45 21 3 20.55 3 20 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "fillOpacity": 0.14,
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M9.5 21 V14.5 C9.5 13.95 9.95 13.5 10.5 13.5 H13.5 C14.05 13.5 14.5 13.95 14.5 14.5 V21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Compass": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 21 C16.97 21 21 16.97 21 12 C21 7.03 16.97 3 12 3 C7.03 3 3 7.03 3 12 C3 16.97 7.03 21 12 21 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M16.24 7.76 L14.12 14.12 L7.76 16.24 L9.88 9.88 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "CompassSelected": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 21 C16.97 21 21 16.97 21 12 C21 7.03 16.97 3 12 3 C7.03 3 3 7.03 3 12 C3 16.97 7.03 21 12 21 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "fillOpacity": 0.14,
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M16.24 7.76 L14.12 14.12 L7.76 16.24 L9.88 9.88 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Plus": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 5.5 V18.5 M5.5 12 H18.5",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Minus": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5.5 12 H18.5",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Inbox": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M22 12 H16 L14 15 H10 L8 12 H2 M5.45 5.11 L2 12 V18 C2 19.1 2.9 20 4 20 H20 C21.1 20 22 19.1 22 18 V12 L18.55 5.11 C18.22 4.43 17.53 4 16.76 4 H7.24 C6.47 4 5.78 4.43 5.45 5.11 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Bell": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 8 C18 4.69 15.31 2 12 2 C8.69 2 6 4.69 6 8 C6 15 3 17 3 17 H21 C21 17 18 15 18 8 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M13.73 21 C13.37 21.6 12.71 22 12 22 C11.29 22 10.63 21.6 10.27 21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "BellSelected": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 8 C18 4.69 15.31 2 12 2 C8.69 2 6 4.69 6 8 C6 15 3 17 3 17 H21 C21 17 18 15 18 8 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "fillOpacity": 0.14,
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M13.73 21 C13.37 21.6 12.71 22 12 22 C11.29 22 10.63 21.6 10.27 21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "User": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M20 21 V19 C20 16.79 18.21 15 16 15 H8 C5.79 15 4 16.79 4 19 V21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M12 11 C14.21 11 16 9.21 16 7 C16 4.79 14.21 3 12 3 C9.79 3 8 4.79 8 7 C8 9.21 9.79 11 12 11 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "UserSelected": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M20 21 V19 C20 16.79 18.21 15 16 15 H8 C5.79 15 4 16.79 4 19 V21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M12 11 C14.21 11 16 9.21 16 7 C16 4.79 14.21 3 12 3 C9.79 3 8 4.79 8 7 C8 9.21 9.79 11 12 11 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "fillOpacity": 0.14,
        "strokeWidth": 2.2,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Search": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M11 19 C15.42 19 19 15.42 19 11 C19 6.58 15.42 3 11 3 C6.58 3 3 6.58 3 11 C3 15.42 6.58 19 11 19 Z M21 21 L16.65 16.65",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "LayoutCards": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 3 H19 C20.1 3 21 3.9 21 5 V8 C21 9.1 20.1 10 19 10 H5 C3.9 10 3 9.1 3 8 V5 C3 3.9 3.9 3 5 3 Z M5 14 H19 C20.1 14 21 14.9 21 16 V19 C21 20.1 20.1 21 19 21 H5 C3.9 21 3 20.1 3 19 V16 C3 14.9 3.9 14 5 14 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "LayoutCompact": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5.2 3 H18.8 C20 3 21 4 21 5.2 V18.8 C21 20 20 21 18.8 21 H5.2 C4 21 3 20 3 18.8 V5.2 C3 4 4 3 5.2 3 Z M3 9 H21 M3 15 H21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "PanelLeftClose": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 4 H19 C20.1 4 21 4.9 21 6 V18 C21 19.1 20.1 20 19 20 H5 C3.9 20 3 19.1 3 18 V6 C3 4.9 3.9 4 5 4 Z M9 4 V20 M16 15 L13 12 L16 9",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "PanelLeftOpen": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 4 H19 C20.1 4 21 4.9 21 6 V18 C21 19.1 20.1 20 19 20 H5 C3.9 20 3 19.1 3 18 V6 C3 4.9 3.9 4 5 4 Z M9 4 V20 M14 9 L17 12 L14 15",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Sidebar": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 4 H19 C20.1 4 21 4.9 21 6 V18 C21 19.1 20.1 20 19 20 H5 C3.9 20 3 19.1 3 18 V6 C3 4.9 3.9 4 5 4 Z M9.5 4 V20 M5.5 8.5 H7.2 M5.5 12 H7.2 M5.5 15.5 H7.2",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.75,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "PanelTop": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 4 H19 C20.1 4 21 4.9 21 6 V18 C21 19.1 20.1 20 19 20 H5 C3.9 20 3 19.1 3 18 V6 C3 4.9 3.9 4 5 4 Z M3 9.5 H21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.75,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Heart": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M19 14 C20.49 12.54 22 10.79 22 8.5 C22 5.46 19.54 3 16.5 3 C14.74 3 13.5 3.5 12 5.1 C10.5 3.5 9.26 3 7.5 3 C4.46 3 2 5.46 2 8.5 C2 10.8 3.5 12.55 5 14 L12 21 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "HeartFilled": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M19 14 C20.49 12.54 22 10.79 22 8.5 C22 5.46 19.54 3 16.5 3 C14.74 3 13.5 3.5 12 5.1 C10.5 3.5 9.26 3 7.5 3 C4.46 3 2 5.46 2 8.5 C2 10.8 3.5 12.55 5 14 L12 21 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "strokeWidth": 1.6,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "MessageCircle": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M7.9 20 C9.18 20.65 10.6 21 12.1 21 C17.07 21 21.1 16.97 21.1 12 C21.1 7.03 17.07 3 12.1 3 C7.13 3 3.1 7.03 3.1 12 C3.1 13.5 3.45 14.92 4.1 16.2 L2.6 21 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Bookmark": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M19 21 L12 16 L5 21 V5 C5 3.9 5.9 3 7 3 H17 C18.1 3 19 3.9 19 5 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "BookmarkFilled": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M19 21 L12 16 L5 21 V5 C5 3.9 5.9 3 7 3 H17 C18.1 3 19 3.9 19 5 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "strokeWidth": 1.5,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Smile": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 21 C16.97 21 21 16.97 21 12 C21 7.03 16.97 3 12 3 C7.03 3 3 7.03 3 12 C3 16.97 7.03 21 12 21 Z M8.5 14.2 C9.4 15.5 10.6 16.1 12 16.1 C13.4 16.1 14.6 15.5 15.5 14.2",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M9.2 8.6 C9.8 8.6 10.3 9.1 10.3 9.7 C10.3 10.3 9.8 10.8 9.2 10.8 C8.6 10.8 8.1 10.3 8.1 9.7 C8.1 9.1 8.6 8.6 9.2 8.6 Z M14.8 8.6 C15.4 8.6 15.9 9.1 15.9 9.7 C15.9 10.3 15.4 10.8 14.8 10.8 C14.2 10.8 13.7 10.3 13.7 9.7 C13.7 9.1 14.2 8.6 14.8 8.6 Z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "Reply": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9 14 L4 9 L9 4 M20 19 V14 C20 11.24 17.76 9 15 9 H4",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Quote": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M10 11 H6.5 C5.67 11 5 10.33 5 9.5 V7.5 C5 6.67 5.67 6 6.5 6 H8.5 C9.33 6 10 6.67 10 7.5 V12.5 C10 15 8.2 17 5.8 17.5 M19 11 H15.5 C14.67 11 14 10.33 14 9.5 V7.5 C14 6.67 14.67 6 15.5 6 H17.5 C18.33 6 19 6.67 19 7.5 V12.5 C19 15 17.2 17 14.8 17.5",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ArrowLeft": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M19 12 H5 M12 19 L5 12 L12 5",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.9,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Close": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 6 L6 18 M6 6 L18 18",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.9,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "MoreHoriz": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 12 H5.02 M12 12 H12.02 M19 12 H19.02",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.4,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Edit": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 20 H21 M16.5 3.5 C17.33 2.67 18.67 2.67 19.5 3.5 C20.33 4.33 20.33 5.67 19.5 6.5 L7 19 L3 20 L4 16 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Trash": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 6 H21 M8 6 V4 C8 3.45 8.45 3 9 3 H15 C15.55 3 16 3.45 16 4 V6 M19 6 V20 C19 20.55 18.55 21 18 21 H6 C5.45 21 5 20.55 5 20 V6",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Link": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M10 13 C10.8 14.1 12.1 14.7 13.5 14.7 C14.7 14.7 15.8 14.2 16.6 13.4 L19.6 10.4 C21.3 8.7 21.3 5.9 19.6 4.2 C17.9 2.5 15.1 2.5 13.4 4.2 L11.7 5.9 M14 11 C13.2 9.9 11.9 9.3 10.5 9.3 C9.3 9.3 8.2 9.8 7.4 10.6 L4.4 13.6 C2.7 15.3 2.7 18.1 4.4 19.8 C6.1 21.5 8.9 21.5 10.6 19.8 L12.3 18.1",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Globe": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 21 C16.97 21 21 16.97 21 12 C21 7.03 16.97 3 12 3 C7.03 3 3 7.03 3 12 C3 16.97 7.03 21 12 21 Z M3 12 H21 M12 3 C14.5 5.5 15.8 8.7 15.8 12 C15.8 15.3 14.5 18.5 12 21 C9.5 18.5 8.2 15.3 8.2 12 C8.2 8.7 9.5 5.5 12 3",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Refresh": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4.86 7.88 C6.3 5.38 8.96 3.75 12 3.75 C15.42 3.75 18.35 5.83 19.62 8.84 M20.15 4.7 V9.05 H15.8 M19.14 16.12 C17.7 18.62 15.04 20.25 12 20.25 C8.58 20.25 5.65 18.17 4.38 15.16 M3.85 19.3 V14.95 H8.2",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Download": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 3.5 V15.2 M7.5 10.8 L12 15.3 L16.5 10.8 M4.5 17.2 V19.2 C4.5 20 5.15 20.5 6 20.5 H18 C18.85 20.5 19.5 20 19.5 19.2 V17.2",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Image": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 3 H19 C20.1 3 21 3.9 21 5 V19 C21 20.1 20.1 21 19 21 H5 C3.9 21 3 20.1 3 19 V5 C3 3.9 3.9 3 5 3 Z M8.5 10 C9.33 10 10 9.33 10 8.5 C10 7.67 9.33 7 8.5 7 C7.67 7 7 7.67 7 8.5 C7 9.33 7.67 10 8.5 10 Z M21 15 L16 10 L5 21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Paperclip": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M21.44 11.05 L12.25 20.24 C10 22.49 6.36 22.49 4.11 20.24 C1.86 17.99 1.86 14.35 4.11 12.1 L13.3 2.91 C14.8 1.41 17.23 1.41 18.73 2.91 C20.23 4.41 20.23 6.84 18.73 8.34 L9.53 17.53 C8.78 18.28 7.57 18.28 6.82 17.53 C6.07 16.78 6.07 15.57 6.82 14.82 L15.31 6.34",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "AtSign": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M16 8 V13 C16 14.66 17.34 16 19 16 C20.66 16 21 14.2 21 12 C21 7.03 16.97 3 12 3 C7.03 3 3 7.03 3 12 C3 16.97 7.03 21 12 21 C14.25 21 16.3 20.17 17.88 18.8 M16 12 C16 14.21 14.21 16 12 16 C9.79 16 8 14.21 8 12 C8 9.79 9.79 8 12 8 C14.21 8 16 9.79 16 12 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Heading": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M6 4 V20 M18 4 V20 M6 12 H18",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.9,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Bold": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M6 4 H14 C16.21 4 18 5.79 18 8 C18 10.21 16.21 12 14 12 H6 Z M6 12 H15 C17.21 12 19 13.79 19 16 C19 18.21 17.21 20 15 20 H6 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.9,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Italic": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M19 4 H10 M14 20 H5 M15 4 L9 20",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.9,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Code": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M16 18 L22 12 L16 6 M8 6 L2 12 L8 18",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Terminal": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 17 L10 11 L4 5 M12 19 H20",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ListBullet": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M8 6 H21 M8 12 H21 M8 18 H21 M3.5 6 H3.52 M3.5 12 H3.52 M3.5 18 H3.52",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "CheckSquare": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9 11 L12 14 L22 4 M21 12 V19 C21 20.1 20.1 21 19 21 H5 C3.9 21 3 20.1 3 19 V5 C3 3.9 3.9 3 5 3 H16",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Table": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 5 C3 3.9 3.9 3 5 3 H19 C20.1 3 21 3.9 21 5 V19 C21 20.1 20.1 21 19 21 H5 C3.9 21 3 20.1 3 19 Z M3 9 H21 M3 15 H21 M9 3 V21 M15 3 V21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "BarChartPoll": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 20 V10 M12 20 V4 M6 20 V14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "EyeOff": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M17.94 17.94 C16.23 19.24 14.15 20 12 20 C5 20 1 12 1 12 C2.24 9.68 3.97 7.66 6.06 6.06 M9.9 4.24 C10.59 4.08 11.29 4 12 4 C19 4 23 12 23 12 C22.39 13.14 21.67 14.2 20.84 15.16 M1 1 L23 23",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Undo": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 7 V13 H9 M21 17 C21 12.03 16.97 8 12 8 C9 8 6.3 9.4 4.6 11.6 L3 13",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Redo": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M21 7 V13 H15 M3 17 C3 12.03 7.03 8 12 8 C15 8 17.7 9.4 19.4 11.6 L21 13",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ChevronRight": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9 18 L15 12 L9 6",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ChevronDown": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M6 9 L12 15 L18 9",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ChevronUp": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 15 L12 9 L6 15",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Check": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M20 6 L9 17 L4 12",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.95,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Settings": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M15 12 C15 13.66 13.66 15 12 15 C10.34 15 9 13.66 9 12 C9 10.34 10.34 9 12 9 C13.66 9 15 10.34 15 12 Z M10.3 3 H13.7 L14.4 5.2 L16.4 6.1 L18.5 5.1 L20.9 7.5 L19.9 9.6 L20.8 11.6 L23 12.3 V11.7 M10.3 3 L9.6 5.2 L7.6 6.1 L5.5 5.1 L3.1 7.5 L4.1 9.6 L3.2 11.6 L3.2 12.4 L4.1 14.4 L3.1 16.5 L5.5 18.9 L7.6 17.9 L9.6 18.8 L10.3 21 H13.7 L14.4 18.8 L16.4 17.9 L18.5 18.9 L20.9 16.5 L19.9 14.4 L20.8 12.4 L20.8 11.6",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "HistoryClock": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 12 C3 7.03 7.03 3 12 3 C16.97 3 21 7.03 21 12 C21 16.97 16.97 21 12 21 C9.3 21 6.88 19.8 5.23 17.9 M3 7 V12 H8 M12 7 V12 L15.5 14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "FileText": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M14 2 H6 C4.9 2 4 2.9 4 4 V20 C4 21.1 4.9 22 6 22 H18 C19.1 22 20 21.1 20 20 V8 Z M14 2 V8 H20 M8 13 H16 M8 17 H13",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Calendar": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 4 H19 C20.1 4 21 4.9 21 6 V20 C21 21.1 20.1 22 19 22 H5 C3.9 22 3 21.1 3 20 V6 C3 4.9 3.9 4 5 4 Z M16 2 V6 M8 2 V6 M3 10 H21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Users": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M17 21 V19 C17 16.79 15.21 15 13 15 H5 C2.79 15 1 16.79 1 19 V21 M9 11 C11.21 11 13 9.21 13 7 C13 4.79 11.21 3 9 3 C6.79 3 5 4.79 5 7 C5 9.21 6.79 11 9 11 Z M23 21 V19 C23 17.13 21.73 15.57 20 15.13 M16 3.13 C17.73 3.57 19 5.13 19 7 C19 8.87 17.73 10.43 16 10.87",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "AwardBadge": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 15 C15.31 15 18 12.31 18 9 C18 5.69 15.31 3 12 3 C8.69 3 6 5.69 6 9 C6 12.31 8.69 15 12 15 Z M8.21 13.89 L7 22 L12 19 L17 22 L15.79 13.88",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Gift": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M20 12 V21 H4 V12 M2 7 H22 V12 H2 Z M12 21 V7 M12 7 H7.5 C6.12 7 5 5.88 5 4.5 C5 3.12 6.12 2 7.5 2 C11 2 12 7 12 7 M12 7 H16.5 C17.88 7 19 5.88 19 4.5 C19 3.12 17.88 2 16.5 2 C13 2 12 7 12 7",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "AppsGrid": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 4 H10 V10 H4 Z M14 4 H20 V10 H14 Z M4 14 H10 V20 H4 Z M14 14 H20 V20 H14 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "KanbanBoard": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 4 H20 V20 H4 Z M9 4 V20 M15 4 V20",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Sparkles": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 3 L14.2 9.8 L21 12 L14.2 14.2 L12 21 L9.8 14.2 L3 12 L9.8 9.8 Z M19 3 V7 M17 5 H21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Layers": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 2 L2 7 L12 12 L22 7 Z M2 12 L12 17 L22 12 M2 17 L12 22 L22 17",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "BookOpen": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M2 4 H8 C10.21 4 12 5.79 12 8 V20 C12 18.34 10.66 17 9 17 H2 Z M22 4 H16 C13.79 4 12 5.79 12 8 V20 C12 18.34 13.34 17 15 17 H22 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Coffee": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M17 8 H18 C20.21 8 22 9.79 22 12 C22 14.21 20.21 16 18 16 H17 M3 8 H17 V15 C17 17.76 14.76 20 12 20 H8 C5.24 20 3 17.76 3 15 Z M6 2 V4 M10 2 V4 M14 2 V4",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Lock": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 11 H19 C20.1 11 21 11.9 21 13 V20 C21 21.1 20.1 22 19 22 H5 C3.9 22 3 21.1 3 20 V13 C3 11.9 3.9 11 5 11 Z M7 11 V7 C7 4.24 9.24 2 12 2 C14.76 2 17 4.24 17 7 V11",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "InfoCircle": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M22 12 C22 17.52 17.52 22 12 22 C6.48 22 2 17.52 2 12 C2 6.48 6.48 2 12 2 C17.52 2 22 6.48 22 12 Z M12 16 V12 M12 8 H12.01",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Sun": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M16 12 C16 14.21 14.21 16 12 16 C9.79 16 8 14.21 8 12 C8 9.79 9.79 8 12 8 C14.21 8 16 9.79 16 12 Z M12 2 V4 M12 20 V22 M4.93 4.93 L6.34 6.34 M17.66 17.66 L19.07 19.07 M2 12 H4 M20 12 H22 M4.93 19.07 L6.34 17.66 M17.66 6.34 L19.07 4.93",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Moon": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M21 12.79 C20.42 16.49 17.24 19.32 13.4 19.32 C9.15 19.32 5.68 15.85 5.68 11.6 C5.68 7.76 8.51 4.58 12.21 4 C11.12 5.47 10.6 7.36 10.9 9.35 C11.42 12.79 14.21 15.58 17.65 16.1 C18.88 16.29 20.06 16.03 21 15.42 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "LogOut": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9 21 H5 C3.9 21 3 20.1 3 19 V5 C3 3.9 3.9 3 5 3 H9 M16 17 L21 12 L16 7 M21 12 H9",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Flame": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M8.5 14.5 C8.5 16.99 10.51 19 13 19 C16.31 19 19 16.31 19 13 C19 8.5 15 5.5 13.5 2.5 C12.8 5.5 10.5 7.5 10.5 10 C9.1 9.4 8.2 8.2 8 7 C6.2 9 5 11.2 5 13.5 C5 17.64 8.36 21 12.5 21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Palette": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C13.38 22 14.5 20.88 14.5 19.5 C14.5 18.89 14.26 18.35 13.86 17.91 C13.48 17.48 13.25 16.93 13.25 16.3 C13.25 14.92 14.37 13.8 15.75 13.8 H17.5 C19.99 13.8 22 11.79 22 9.3 C22 5.27 17.52 2 12 2 Z M7.5 10.5 H7.52 M10.5 7.5 H10.52 M14.5 7.5 H14.52 M17.5 10.5 H17.52",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Sliders": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 21 V14 M4 10 V3 M12 21 V12 M12 8 V3 M20 21 V16 M20 12 V3 M1 14 H7 M9 8 H15 M17 16 H23",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ExternalLink": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 13 V19 C18 20.1 17.1 21 16 21 H5 C3.9 21 3 20.1 3 19 V8 C3 6.9 3.9 6 5 6 H11 M15 3 H21 V9 M10 14 L21 3",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ArrowRight": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M5 12 H19 M13 6 L19 12 L13 18",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 2.0,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ShieldCheck": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 2.5 L4.5 5.8 V11.4 C4.5 16.5 7.7 20.5 12 21.8 C16.3 20.5 19.5 16.5 19.5 11.4 V5.8 Z M9 12.2 L11.1 14.3 L15.2 10.2",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Flag": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 15 C5.5 14 7 14 8.5 15 C10 16 12 16 13.5 15 C15 14 16.5 14 19 15 V4 C16.5 3 15 3 13.5 4 C12 5 10 5 8.5 4 C7 3 5.5 3 4 4 Z M4 22 V15",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "AlertTriangle": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M10.29 3.86 L1.82 18 C1.1 19.2 1.97 20.7 3.38 20.7 H20.62 C22.03 20.7 22.9 19.2 22.18 18 L13.71 3.86 C13 2.66 11 2.66 10.29 3.86 Z M12 9 V13.2 M12 17 L12.01 17",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "WifiSpeed": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M2.5 9 C7.8 4.3 16.2 4.3 21.5 9 M5.8 12.5 C9.3 9.4 14.7 9.4 18.2 12.5 M9.2 16 C10.8 14.6 13.2 14.6 14.8 16 M12 19.2 L12.01 19.2",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "BoostRocket": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M20.6 2.5 C14.9 2.1 10.7 4.5 7.8 8.4 L5.4 8.5 C4.6 8.6 4 9 3.6 9.7 L1.9 12.9 C1.6 13.5 2 14.1 2.7 14.1 L6.1 14 L10 17.9 L9.9 21.3 C9.9 22 10.5 22.4 11.1 22.1 L14.3 20.4 C15 20 15.4 19.4 15.5 18.6 L15.6 16.2 C19.5 13.3 21.9 9.1 21.5 3.4 C21.5 2.9 21.1 2.5 20.6 2.5 Z M15.4 6.9 C16.4 6.9 17.2 7.7 17.2 8.7 C17.2 9.7 16.4 10.5 15.4 10.5 C14.4 10.5 13.6 9.7 13.6 8.7 C13.6 7.7 14.4 6.9 15.4 6.9 Z",
        "fill": "currentColor",
        "stroke": "none",
        "fillRule": "evenodd",
        "clipRule": "evenodd"
      }
    ]
  },
  "Rocket": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 15 L9 12 C9.8 10.4 10.8 8.9 12 7.6 C14.8 4.5 18.3 2.5 21.5 2.5 C21.5 5.7 19.5 9.2 16.4 12 C15.1 13.2 13.6 14.2 12 15 Z M15.5 8.5 L15.52 8.5 M9 12 H4.5 C5 9.5 6.2 8 8.2 7.5 M12 15 V19.5 C14.5 19 16 17.8 16.5 15.8 M4.5 16.5 C3.2 17.8 2.8 21.2 2.8 21.2 C2.8 21.2 6.2 20.8 7.5 19.5 C8.3 18.7 8.3 17.3 7.5 16.5 C6.7 15.7 5.3 15.7 4.5 16.5 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ThumbUp": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M7 10 V20 M15 5.88 L14 10 H19.83 C21.02 10 21.92 11.07 21.7 12.24 L20.3 19.24 C20.11 20.26 19.22 21 18.18 21 H5 C3.9 21 3 20.1 3 19 V12 C3 10.9 3.9 10 5 10 H7.76 C8.56 10 9.29 9.52 9.6 8.78 L12 3 C13.66 3 15 4.34 15 6 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Crown": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 18 H21 M4 15 L2.5 6.5 L8.2 10.5 L12 4.5 L15.8 10.5 L21.5 6.5 L20 15 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Trophy": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M6 9 H4.5 C3.12 9 2 7.88 2 6.5 V5 H6 M18 9 H19.5 C20.88 9 22 7.88 22 6.5 V5 H18 M6 3 H18 V9 C18 12.31 15.31 15 12 15 C8.69 15 6 12.31 6 9 Z M12 15 V20 M8 20 H16",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "VerifiedBadge": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 2.5 L14.8 4.6 L18.3 4.2 L19.2 7.6 L21.8 10 L20.5 13.3 L21.5 16.7 L18.3 18.4 L16.8 21.5 L13.3 20.8 L10.7 20.8 L7.2 21.5 L5.7 18.4 L2.5 16.7 L3.5 13.3 L2.2 10 L4.8 7.6 L5.7 4.2 L9.2 4.6 Z M9 12.2 L11.1 14.3 L15.3 10.1",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Seedling": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 21 V10 M12 14 C7.5 14 4 10.5 4 6 C8.5 6 12 9.5 12 14 Z M12 12 C16.5 12 20 8.5 20 4 C15.5 4 12 7.5 12 12 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Bolt": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M13 2 L4 14 H11 L10 22 L20 10 H13 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Star": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 2.5 L14.9 8.4 L21.4 9.3 L16.7 13.9 L17.8 20.4 L12 17.3 L6.2 20.4 L7.3 13.9 L2.6 9.3 L9.1 8.4 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Bug": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M8 2 L9.88 3.88 M16 2 L14.12 3.88 M9 7.13 V6 C9 4.34 10.34 3 12 3 C13.66 3 15 4.34 15 6 V7.13 M12 20 C8.69 20 6 17.31 6 14 V10 C6 8.34 7.34 7 9 7 H15 C16.66 7 18 8.34 18 10 V14 C18 17.31 15.31 20 12 20 Z M12 20 V11 M2 13 H6 M18 13 H22",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Coins": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9.5 15 C12.54 15 15 12.54 15 9.5 C15 6.46 12.54 4 9.5 4 C6.46 4 4 6.46 4 9.5 C4 12.54 6.46 15 9.5 15 Z M15.2 8.2 C17.95 8.78 20 11.2 20 14.1 C20 17.41 17.31 20.1 14 20.1 C11.1 20.1 8.68 18.05 8.1 15.3",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Eye": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M2 12 C3.8 7.5 7.5 5 12 5 C16.5 5 20.2 7.5 22 12 C20.2 16.5 16.5 19 12 19 C7.5 19 3.8 16.5 2 12 Z M12 15 C13.66 15 15 13.66 15 12 C15 10.34 13.66 9 12 9 C10.34 9 9 10.34 9 12 C9 13.66 10.34 15 12 15 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Share": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M18 8 C19.66 8 21 6.66 21 5 C21 3.34 19.66 2 18 2 C16.34 2 15 3.34 15 5 C15 6.66 16.34 8 18 8 Z M6 15 C7.66 15 9 13.66 9 12 C9 10.34 7.66 9 6 9 C4.34 9 3 10.34 3 12 C3 13.66 4.34 15 6 15 Z M18 22 C19.66 22 21 20.66 21 19 C21 17.34 19.66 16 18 16 C16.34 16 15 17.34 15 19 C15 20.66 16.34 22 18 22 Z M8.59 13.51 L15.42 17.49 M15.41 6.51 L8.59 10.49",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ShoppingBag": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M6 2 L3 6 V20 C3 21.1 3.9 22 5 22 H19 C20.1 22 21 21.1 21 20 V6 L18 2 Z M3 6 H21 M16 10 C16 12.21 14.21 14 12 14 C9.79 14 8 12.21 8 10",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Megaphone": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 11 L21 3 V19 L3 13 Z M6 14 V19 C6 20.1 6.9 21 8 21 H9.5 C10.6 21 11.5 20.1 11.5 19 V15.8",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "CpuChip": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M6 4 H18 C19.1 4 20 4.9 20 6 V18 C20 19.1 19.1 20 18 20 H6 C4.9 20 4 19.1 4 18 V6 C4 4.9 4.9 4 6 4 Z M9 9 H15 V15 H9 Z M9 1 V4 M15 1 V4 M9 20 V23 M15 20 V23 M20 9 H23 M20 14 H23 M1 9 H4 M1 14 H4",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Anchor": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 8 C13.66 8 15 6.66 15 5 C15 3.34 13.66 2 12 2 C10.34 2 9 3.34 9 5 C9 6.66 10.34 8 12 8 Z M12 8 V22 M5 12 H2 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 H19",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "CloudServer": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 4 H20 C21.1 4 22 4.9 22 6 V10 C22 11.1 21.1 12 20 12 H4 C2.9 12 2 11.1 2 10 V6 C2 4.9 2.9 4 4 4 Z M4 12 H20 C21.1 12 22 12.9 22 14 V18 C22 19.1 21.1 20 20 20 H4 C2.9 20 2 19.1 2 18 V14 C2 12.9 2.9 12 4 12 Z M6 8 H6.02 M6 16 H6.02",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "AppleLogo": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M15.65 2 C15.77 3.19 15.28 4.35 14.51 5.21 C13.72 6.1 12.46 6.79 11.23 6.69 C11.09 5.53 11.66 4.33 12.4 3.51 C13.19 2.62 14.53 2.04 15.65 2 Z M19.06 16.92 C18.57 18.04 18.06 18.99 17.27 19.98 C16.29 21.2 15.11 22.02 13.88 22.04 C12.6 22.06 11.98 21.29 10.51 21.29 C9.03 21.29 8.36 22.02 7.12 22.06 C5.86 22.1 4.82 21.14 3.84 19.92 C2.04 17.68 0.87 13.6 2.37 10.61 C3.38 8.6 5.19 7.37 7.11 7.34 C8.43 7.31 9.67 8.21 10.48 8.21 C11.29 8.21 12.78 7.12 14.37 7.28 C15.04 7.31 16.91 7.55 18.11 9.29 C18.01 9.35 15.88 10.59 15.9 13.17 C15.93 16.26 18.61 17.29 19.06 16.92 Z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "Send": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M22 2 L11 13 M22 2 L15 22 L11 13 L2 9 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.9,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "FaCode": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M392.8 1.2c-17-4.9-34.7 5-39.6 22l-128 448c-4.9 17 5 34.7 22 39.6s34.7-5 39.6-22l128-448c4.9-17-5-34.7-22-39.6zm80.6 120.1c-12.5 12.5-12.5 32.8 0 45.3L562.7 256l-89.4 89.4c-12.5 12.5-12.5 32.8 0 45.3s32.8 12.5 45.3 0l112-112c12.5-12.5 12.5-32.8 0-45.3l-112-112c-12.5-12.5-32.8-12.5-45.3 0zm-306.7 0c-12.5-12.5-32.8-12.5-45.3 0l-112 112c-12.5 12.5-12.5 32.8 0 45.3l112 112c12.5 12.5 32.8 12.5 45.3 0s12.5-32.8 0-45.3L77.3 256l89.4-89.4c12.5-12.5 12.5-32.8 0-45.3z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "FaSeedling": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M512 32c0 113.6-84.6 207.5-194.2 222c-7.1-53.4-30.6-101.6-65.3-139.3C290.8 46.3 364 0 448 0h32c17.7 0 32 14.3 32 32zM0 96C0 78.3 14.3 64 32 64H64c123.7 0 224 100.3 224 224v32V480c0 17.7-14.3 32-32 32s-32-14.3-32-32V320C100.3 320 0 219.7 0 96z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaShareNodes": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M64 32C28.7 32 0 60.7 0 96V416c0 35.3 28.7 64 64 64H384c35.3 0 64-28.7 64-64V96c0-35.3-28.7-64-64-64H64zM384 160c0 35.3-28.7 64-64 64c-15.4 0-29.5-5.4-40.6-14.5L194.1 256l85.3 46.5c11-9.1 25.2-14.5 40.6-14.5c35.3 0 64 28.7 64 64s-28.7 64-64 64s-64-28.7-64-64c0-2.5 .1-4.9 .4-7.3L174.5 300c-11.7 12.3-28.2 20-46.5 20c-35.3 0-64-28.7-64-64s28.7-64 64-64c18.3 0 34.8 7.7 46.5 20l81.9-44.7c-.3-2.4-.4-4.9-.4-7.3c0-35.3 28.7-64 64-64s64 28.7 64 64z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaHardDrive": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M0 96C0 60.7 28.7 32 64 32H448c35.3 0 64 28.7 64 64V280.4c-17-15.2-39.4-24.4-64-24.4H64c-24.6 0-47 9.2-64 24.4V96zM64 288H448c35.3 0 64 28.7 64 64v64c0 35.3-28.7 64-64 64H64c-35.3 0-64-28.7-64-64V352c0-35.3 28.7-64 64-64zM320 416a32 32 0 1 0 0-64 32 32 0 1 0 0 64zm128-32a32 32 0 1 0 -64 0 32 32 0 1 0 64 0z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaBook": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M96 0C43 0 0 43 0 96V416c0 53 43 96 96 96H384h32c17.7 0 32-14.3 32-32s-14.3-32-32-32V384c17.7 0 32-14.3 32-32V32c0-17.7-14.3-32-32-32H384 96zm0 384H352v64H96c-17.7 0-32-14.3-32-32s14.3-32 32-32zm32-240c0-8.8 7.2-16 16-16H336c8.8 0 16 7.2 16 16s-7.2 16-16 16H144c-8.8 0-16-7.2-16-16zm16 48H336c8.8 0 16 7.2 16 16s-7.2 16-16 16H144c-8.8 0-16-7.2-16-16s7.2-16 16-16z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaBriefcase": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M184 48H328c4.4 0 8 3.6 8 8V96H176V56c0-4.4 3.6-8 8-8zm-56 8V96H64C28.7 96 0 124.7 0 160v96H192 320 512V160c0-35.3-28.7-64-64-64H384V56c0-30.9-25.1-56-56-56H184c-30.9 0-56 25.1-56 56zM512 288H320v32c0 17.7-14.3 32-32 32H224c-17.7 0-32-14.3-32-32V288H0V416c0 35.3 28.7 64 64 64H448c35.3 0 64-28.7 64-64V288z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaBookOpenReader": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M160 96a96 96 0 1 1 192 0A96 96 0 1 1 160 96zm80 152V512l-48.4-24.2c-20.9-10.4-43.5-17-66.8-19.3l-96-9.6C12.5 457.2 0 443.5 0 427V224c0-17.7 14.3-32 32-32H62.3c63.6 0 125.6 19.6 177.7 56zm32 264V248c52.1-36.4 114.1-56 177.7-56H480c17.7 0 32 14.3 32 32V427c0 16.4-12.5 30.2-28.8 31.8l-96 9.6c-23.2 2.3-45.9 8.9-66.8 19.3L272 512z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaNewspaper": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M96 96c0-35.3 28.7-64 64-64H448c35.3 0 64 28.7 64 64V416c0 35.3-28.7 64-64 64H80c-44.2 0-80-35.8-80-80V128c0-17.7 14.3-32 32-32s32 14.3 32 32V400c0 8.8 7.2 16 16 16s16-7.2 16-16V96zm64 24v80c0 13.3 10.7 24 24 24H296c13.3 0 24-10.7 24-24V120c0-13.3-10.7-24-24-24H184c-13.3 0-24 10.7-24 24zm208-8c0 8.8 7.2 16 16 16h48c8.8 0 16-7.2 16-16s-7.2-16-16-16H384c-8.8 0-16 7.2-16 16zm0 96c0 8.8 7.2 16 16 16h48c8.8 0 16-7.2 16-16s-7.2-16-16-16H384c-8.8 0-16 7.2-16 16zM160 304c0 8.8 7.2 16 16 16H432c8.8 0 16-7.2 16-16s-7.2-16-16-16H176c-8.8 0-16 7.2-16 16zm0 96c0 8.8 7.2 16 16 16H432c8.8 0 16-7.2 16-16s-7.2-16-16-16H176c-8.8 0-16 7.2-16 16z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaRss": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M0 64C0 46.3 14.3 32 32 32c229.8 0 416 186.2 416 416c0 17.7-14.3 32-32 32s-32-14.3-32-32C384 253.6 226.4 96 32 96C14.3 96 0 81.7 0 64zM0 416a64 64 0 1 1 128 0A64 64 0 1 1 0 416zM32 160c159.1 0 288 128.9 288 288c0 17.7-14.3 32-32 32s-32-14.3-32-32c0-123.7-100.3-224-224-224c-17.7 0-32-14.3-32-32s14.3-32 32-32z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaPiggyBank": {
    "viewBox": "0 0 576 576",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M400 96l0 .7c-5.3-.4-10.6-.7-16-.7H256c-16.5 0-32.5 2.1-47.8 6c-.1-2-.2-4-.2-6c0-53 43-96 96-96s96 43 96 96zm-16 32c3.5 0 7 .1 10.4 .3c4.2 .3 8.4 .7 12.6 1.3C424.6 109.1 450.8 96 480 96h11.5c10.4 0 18 9.8 15.5 19.9l-13.8 55.2c15.8 14.8 28.7 32.8 37.5 52.9H544c17.7 0 32 14.3 32 32v96c0 17.7-14.3 32-32 32H512c-9.1 12.1-19.9 22.9-32 32v64c0 17.7-14.3 32-32 32H416c-17.7 0-32-14.3-32-32V448H256v32c0 17.7-14.3 32-32 32H192c-17.7 0-32-14.3-32-32V416c-34.9-26.2-58.7-66.3-63.2-112H68c-37.6 0-68-30.4-68-68s30.4-68 68-68h4c13.3 0 24 10.7 24 24s-10.7 24-24 24H68c-11 0-20 9-20 20s9 20 20 20H99.2c12.1-59.8 57.7-107.5 116.3-122.8c12.9-3.4 26.5-5.2 40.5-5.2H384zm64 136a24 24 0 1 0 -48 0 24 24 0 1 0 48 0z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 32)"
      }
    ]
  },
  "FaDroplet": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M192 512C86 512 0 426 0 320C0 228.8 130.2 57.7 166.6 11.7C172.6 4.2 181.5 0 191.1 0h1.8c9.6 0 18.5 4.2 24.5 11.7C253.8 57.7 384 228.8 384 320c0 106-86 192-192 192zM96 336c0-8.8-7.2-16-16-16s-16 7.2-16 16c0 61.9 50.1 112 112 112c8.8 0 16-7.2 16-16s-7.2-16-16-16c-44.2 0-80-35.8-80-80z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(64 0)"
      }
    ]
  },
  "FaHurricane": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M0 208C0 104.4 75.7 18.5 174.9 2.6C184 1.2 192 8.6 192 17.9V81.2c0 8.4 6.5 15.3 14.7 16.5C307 112.5 384 199 384 303.4c0 103.6-75.7 189.5-174.9 205.4c-9.2 1.5-17.1-5.9-17.1-15.2V430.2c0-8.4-6.5-15.3-14.7-16.5C77 398.9 0 312.4 0 208zm288 48A96 96 0 1 0 96 256a96 96 0 1 0 192 0zm-96-32a32 32 0 1 1 0 64 32 32 0 1 1 0-64z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(64 0)"
      }
    ]
  },
  "FaComments": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M208 352c114.9 0 208-78.8 208-176S322.9 0 208 0S0 78.8 0 176c0 38.6 14.7 74.3 39.6 103.4c-3.5 9.4-8.7 17.7-14.2 24.7c-4.8 6.2-9.7 11-13.3 14.3c-1.8 1.6-3.3 2.9-4.3 3.7c-.5 .4-.9 .7-1.1 .8l-.2 .2 0 0 0 0C1 327.2-1.4 334.4 .8 340.9S9.1 352 16 352c21.8 0 43.8-5.6 62.1-12.5c9.2-3.5 17.8-7.4 25.3-11.4C134.1 343.3 169.8 352 208 352zM448 176c0 112.3-99.1 196.9-216.5 207C255.8 457.4 336.4 512 432 512c38.2 0 73.9-8.7 104.7-23.9c7.5 4 16 7.9 25.2 11.4c18.3 6.9 40.3 12.5 62.1 12.5c6.9 0 13.1-4.5 15.2-11.1c2.1-6.6-.2-13.8-5.8-17.9l0 0 0 0-.2-.2c-.2-.2-.6-.4-1.1-.8c-1-.8-2.5-2-4.3-3.7c-3.6-3.3-8.5-8.1-13.3-14.3c-5.5-7-10.7-15.4-14.2-24.7c24.9-29 39.6-64.7 39.6-103.4c0-92.8-84.9-168.9-192.6-175.5c.4 5.1 .6 10.3 .6 15.5z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "FaBullhorn": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M480 32c0-12.9-7.8-24.6-19.8-29.6s-25.7-2.2-34.9 6.9L381.7 53c-48 48-113.1 75-181 75H192 160 64c-35.3 0-64 28.7-64 64v96c0 35.3 28.7 64 64 64l0 128c0 17.7 14.3 32 32 32h64c17.7 0 32-14.3 32-32V352l8.7 0c67.9 0 133 27 181 75l43.6 43.6c9.2 9.2 22.9 11.9 34.9 6.9s19.8-16.6 19.8-29.6V300.4c18.6-8.8 32-32.5 32-60.4s-13.4-51.6-32-60.4V32zm-64 76.7V240 371.3C357.2 317.8 280.5 288 200.7 288H192V192h8.7c79.8 0 156.5-29.8 215.3-83.3z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaAward": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M173.8 5.5c11-7.3 25.4-7.3 36.4 0L228 17.2c6 3.9 13 5.8 20.1 5.4l21.3-1.3c13.2-.8 25.6 6.4 31.5 18.2l9.6 19.1c3.2 6.4 8.4 11.5 14.7 14.7L344.5 83c11.8 5.9 19 18.3 18.2 31.5l-1.3 21.3c-.4 7.1 1.5 14.2 5.4 20.1l11.8 17.8c7.3 11 7.3 25.4 0 36.4L366.8 228c-3.9 6-5.8 13-5.4 20.1l1.3 21.3c.8 13.2-6.4 25.6-18.2 31.5l-19.1 9.6c-6.4 3.2-11.5 8.4-14.7 14.7L301 344.5c-5.9 11.8-18.3 19-31.5 18.2l-21.3-1.3c-7.1-.4-14.2 1.5-20.1 5.4l-17.8 11.8c-11 7.3-25.4 7.3-36.4 0L156 366.8c-6-3.9-13-5.8-20.1-5.4l-21.3 1.3c-13.2 .8-25.6-6.4-31.5-18.2l-9.6-19.1c-3.2-6.4-8.4-11.5-14.7-14.7L39.5 301c-11.8-5.9-19-18.3-18.2-31.5l1.3-21.3c.4-7.1-1.5-14.2-5.4-20.1L5.5 210.2c-7.3-11-7.3-25.4 0-36.4L17.2 156c3.9-6 5.8-13 5.4-20.1l-1.3-21.3c-.8-13.2 6.4-25.6 18.2-31.5l19.1-9.6C65 70.2 70.2 65 73.4 58.6L83 39.5c5.9-11.8 18.3-19 31.5-18.2l21.3 1.3c7.1 .4 14.2-1.5 20.1-5.4L173.8 5.5zM272 192a80 80 0 1 0 -160 0 80 80 0 1 0 160 0zM1.3 441.8L44.4 339.3c.2 .1 .3 .2 .4 .4l9.6 19.1c11.7 23.2 36 37.3 62 35.8l21.3-1.3c.2 0 .5 0 .7 .2l17.8 11.8c5.1 3.3 10.5 5.9 16.1 7.7l-37.6 89.3c-2.3 5.5-7.4 9.2-13.3 9.7s-11.6-2.2-14.8-7.2L74.4 455.5l-56.1 8.3c-5.7 .8-11.4-1.5-15-6s-4.3-10.7-2.1-16zm248 60.4L211.7 413c5.6-1.8 11-4.3 16.1-7.7l17.8-11.8c.2-.1 .4-.2 .7-.2l21.3 1.3c26 1.5 50.3-12.6 62-35.8l9.6-19.1c.1-.2 .2-.3 .4-.4l43.2 102.5c2.2 5.3 1.4 11.4-2.1 16s-9.3 6.9-15 6l-56.1-8.3-32.2 49.2c-3.2 5-8.9 7.7-14.8 7.2s-11-4.3-13.3-9.7z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(64 0)"
      }
    ]
  },
  "FaUsers": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M144 0a80 80 0 1 1 0 160A80 80 0 1 1 144 0zM512 0a80 80 0 1 1 0 160A80 80 0 1 1 512 0zM0 298.7C0 239.8 47.8 192 106.7 192h42.7c15.9 0 31 3.5 44.6 9.7c-1.3 7.2-1.9 14.7-1.9 22.3c0 38.2 16.8 72.5 43.3 96c-.2 0-.4 0-.7 0H21.3C9.6 320 0 310.4 0 298.7zM405.3 320c-.2 0-.4 0-.7 0c26.6-23.5 43.3-57.8 43.3-96c0-7.6-.7-15-1.9-22.3c13.6-6.3 28.7-9.7 44.6-9.7h42.7C592.2 192 640 239.8 640 298.7c0 11.8-9.6 21.3-21.3 21.3H405.3zM224 224a96 96 0 1 1 192 0 96 96 0 1 1 -192 0zM128 485.3C128 411.7 187.7 352 261.3 352H378.7C452.3 352 512 411.7 512 485.3c0 14.7-11.9 26.7-26.7 26.7H154.7c-14.7 0-26.7-11.9-26.7-26.7z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "FaClone": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M288 448H64V224h64V160H64c-35.3 0-64 28.7-64 64V448c0 35.3 28.7 64 64 64H288c35.3 0 64-28.7 64-64V384H288v64zm-64-96H448c35.3 0 64-28.7 64-64V64c0-35.3-28.7-64-64-64H224c-35.3 0-64 28.7-64 64V288c0 35.3 28.7 64 64 64z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaLock": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M144 144v48H304V144c0-44.2-35.8-80-80-80s-80 35.8-80 80zM80 192V144C80 64.5 144.5 0 224 0s144 64.5 144 144v48h16c35.3 0 64 28.7 64 64V448c0 35.3-28.7 64-64 64H64c-35.3 0-64-28.7-64-64V256c0-35.3 28.7-64 64-64H80z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaFaucet": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M192 96v12L96 96c-17.7 0-32 14.3-32 32s14.3 32 32 32l96-12 31-3.9 1-.1 1 .1 31 3.9 96 12c17.7 0 32-14.3 32-32s-14.3-32-32-32l-96 12V96c0-17.7-14.3-32-32-32s-32 14.3-32 32zM32 256c-17.7 0-32 14.3-32 32v64c0 17.7 14.3 32 32 32H132.1c20.2 29 53.9 48 91.9 48s71.7-19 91.9-48H352c17.7 0 32 14.3 32 32s14.3 32 32 32h64c17.7 0 32-14.3 32-32c0-88.4-71.6-160-160-160H320l-22.6-22.6c-6-6-14.1-9.4-22.6-9.4H256V180.2l-32-4-32 4V224H173.3c-8.5 0-16.6 3.4-22.6 9.4L128 256H32z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaStore": {
    "viewBox": "0 0 576 576",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M547.6 103.8L490.3 13.1C485.2 5 476.1 0 466.4 0H109.6C99.9 0 90.8 5 85.7 13.1L28.3 103.8c-29.6 46.8-3.4 111.9 51.9 119.4c4 .5 8.1 .8 12.1 .8c26.1 0 49.3-11.4 65.2-29c15.9 17.6 39.1 29 65.2 29c26.1 0 49.3-11.4 65.2-29c15.9 17.6 39.1 29 65.2 29c26.2 0 49.3-11.4 65.2-29c16 17.6 39.1 29 65.2 29c4.1 0 8.1-.3 12.1-.8c55.5-7.4 81.8-72.5 52.1-119.4zM499.7 254.9l-.1 0c-5.3 .7-10.7 1.1-16.2 1.1c-12.4 0-24.3-1.9-35.4-5.3V384H128V250.6c-11.2 3.5-23.2 5.4-35.6 5.4c-5.5 0-11-.4-16.3-1.1l-.1 0c-4.1-.6-8.1-1.3-12-2.3V384v64c0 35.3 28.7 64 64 64H448c35.3 0 64-28.7 64-64V384 252.6c-4 1-8 1.8-12.3 2.3z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 32)"
      }
    ]
  },
  "FaRocket": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M156.6 384.9L125.7 354c-8.5-8.5-11.5-20.8-7.7-32.2c3-8.9 7-20.5 11.8-33.8L24 288c-8.6 0-16.6-4.6-20.9-12.1s-4.2-16.7 .2-24.1l52.5-88.5c13-21.9 36.5-35.3 61.9-35.3l82.3 0c2.4-4 4.8-7.7 7.2-11.3C289.1-4.1 411.1-8.1 483.9 5.3c11.6 2.1 20.6 11.2 22.8 22.8c13.4 72.9 9.3 194.8-111.4 276.7c-3.5 2.4-7.3 4.8-11.3 7.2v82.3c0 25.4-13.4 49-35.3 61.9l-88.5 52.5c-7.4 4.4-16.6 4.5-24.1 .2s-12.1-12.2-12.1-20.9V380.8c-14.1 4.9-26.4 8.9-35.7 11.9c-11.2 3.6-23.4 .5-31.8-7.8zM384 168a40 40 0 1 0 0-80 40 40 0 1 0 0 80z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaCoins": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M512 80c0 18-14.3 34.6-38.4 48c-29.1 16.1-72.5 27.5-122.3 30.9c-3.7-1.8-7.4-3.5-11.3-5C300.6 137.4 248.2 128 192 128c-8.3 0-16.4 .2-24.5 .6l-1.1-.6C142.3 114.6 128 98 128 80c0-44.2 86-80 192-80S512 35.8 512 80zM160.7 161.1c10.2-.7 20.7-1.1 31.3-1.1c62.2 0 117.4 12.3 152.5 31.4C369.3 204.9 384 221.7 384 240c0 4-.7 7.9-2.1 11.7c-4.6 13.2-17 25.3-35 35.5c0 0 0 0 0 0c-.1 .1-.3 .1-.4 .2l0 0 0 0c-.3 .2-.6 .3-.9 .5c-35 19.4-90.8 32-153.6 32c-59.6 0-112.9-11.3-148.2-29.1c-1.9-.9-3.7-1.9-5.5-2.9C14.3 274.6 0 258 0 240c0-34.8 53.4-64.5 128-75.4c10.5-1.5 21.4-2.7 32.7-3.5zM416 240c0-21.9-10.6-39.9-24.1-53.4c28.3-4.4 54.2-11.4 76.2-20.5c16.3-6.8 31.5-15.2 43.9-25.5V176c0 19.3-16.5 37.1-43.8 50.9c-14.6 7.4-32.4 13.7-52.4 18.5c.1-1.8 .2-3.5 .2-5.3zm-32 96c0 18-14.3 34.6-38.4 48c-1.8 1-3.6 1.9-5.5 2.9C304.9 404.7 251.6 416 192 416c-62.8 0-118.6-12.6-153.6-32C14.3 370.6 0 354 0 336V300.6c12.5 10.3 27.6 18.7 43.9 25.5C83.4 342.6 135.8 352 192 352s108.6-9.4 148.1-25.9c7.8-3.2 15.3-6.9 22.4-10.9c6.1-3.4 11.8-7.2 17.2-11.2c1.5-1.1 2.9-2.3 4.3-3.4V304v5.7V336zm32 0V304 278.1c19-4.2 36.5-9.5 52.1-16c16.3-6.8 31.5-15.2 43.9-25.5V272c0 10.5-5 21-14.9 30.9c-16.3 16.3-45 29.7-81.3 38.4c.1-1.7 .2-3.5 .2-5.3zM192 448c56.2 0 108.6-9.4 148.1-25.9c16.3-6.8 31.5-15.2 43.9-25.5V432c0 44.2-86 80-192 80S0 476.2 0 432V396.6c12.5 10.3 27.6 18.7 43.9 25.5C83.4 438.6 135.8 448 192 448z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaLightbulb": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M272 384c9.6-31.9 29.5-59.1 49.2-86.2l0 0c5.2-7.1 10.4-14.2 15.4-21.4c19.8-28.5 31.4-63 31.4-100.3C368 78.8 289.2 0 192 0S16 78.8 16 176c0 37.3 11.6 71.9 31.4 100.3c5 7.2 10.2 14.3 15.4 21.4l0 0c19.8 27.1 39.7 54.4 49.2 86.2H272zM192 512c44.2 0 80-35.8 80-80V416H112v16c0 44.2 35.8 80 80 80zM112 176c0 8.8-7.2 16-16 16s-16-7.2-16-16c0-61.9 50.1-112 112-112c8.8 0 16 7.2 16 16s-7.2 16-16 16c-44.2 0-80 35.8-80 80z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(64 0)"
      }
    ]
  },
  "FaWater": {
    "viewBox": "0 0 576 576",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M269.5 69.9c11.1-7.9 25.9-7.9 37 0C329 85.4 356.5 96 384 96c26.9 0 55.4-10.8 77.4-26.1l0 0c11.9-8.5 28.1-7.8 39.2 1.7c14.4 11.9 32.5 21 50.6 25.2c17.2 4 27.9 21.2 23.9 38.4s-21.2 27.9-38.4 23.9c-24.5-5.7-44.9-16.5-58.2-25C449.5 149.7 417 160 384 160c-31.9 0-60.6-9.9-80.4-18.9c-5.8-2.7-11.1-5.3-15.6-7.7c-4.5 2.4-9.7 5.1-15.6 7.7c-19.8 9-48.5 18.9-80.4 18.9c-33 0-65.5-10.3-94.5-25.8c-13.4 8.4-33.7 19.3-58.2 25c-17.2 4-34.4-6.7-38.4-23.9s6.7-34.4 23.9-38.4C42.8 92.6 61 83.5 75.3 71.6c11.1-9.5 27.3-10.1 39.2-1.7l0 0C136.7 85.2 165.1 96 192 96c27.5 0 55-10.6 77.5-26.1zm37 288C329 373.4 356.5 384 384 384c26.9 0 55.4-10.8 77.4-26.1l0 0c11.9-8.5 28.1-7.8 39.2 1.7c14.4 11.9 32.5 21 50.6 25.2c17.2 4 27.9 21.2 23.9 38.4s-21.2 27.9-38.4 23.9c-24.5-5.7-44.9-16.5-58.2-25C449.5 437.7 417 448 384 448c-31.9 0-60.6-9.9-80.4-18.9c-5.8-2.7-11.1-5.3-15.6-7.7c-4.5 2.4-9.7 5.1-15.6 7.7c-19.8 9-48.5 18.9-80.4 18.9c-33 0-65.5-10.3-94.5-25.8c-13.4 8.4-33.7 19.3-58.2 25c-17.2 4-34.4-6.7-38.4-23.9s6.7-34.4 23.9-38.4c18.1-4.2 36.2-13.3 50.6-25.2c11.1-9.4 27.3-10.1 39.2-1.7l0 0C136.7 373.2 165.1 384 192 384c27.5 0 55-10.6 77.5-26.1c11.1-7.9 25.9-7.9 37 0zm0-144C329 229.4 356.5 240 384 240c26.9 0 55.4-10.8 77.4-26.1l0 0c11.9-8.5 28.1-7.8 39.2 1.7c14.4 11.9 32.5 21 50.6 25.2c17.2 4 27.9 21.2 23.9 38.4s-21.2 27.9-38.4 23.9c-24.5-5.7-44.9-16.5-58.2-25C449.5 293.7 417 304 384 304c-31.9 0-60.6-9.9-80.4-18.9c-5.8-2.7-11.1-5.3-15.6-7.7c-4.5 2.4-9.7 5.1-15.6 7.7c-19.8 9-48.5 18.9-80.4 18.9c-33 0-65.5-10.3-94.5-25.8c-13.4 8.4-33.7 19.3-58.2 25c-17.2 4-34.4-6.7-38.4-23.9s6.7-34.4 23.9-38.4c18.1-4.2 36.2-13.3 50.6-25.2c11.1-9.5 27.3-10.1 39.2-1.7l0 0C136.7 229.2 165.1 240 192 240c27.5 0 55-10.6 77.5-26.1c11.1-7.9 25.9-7.9 37 0z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 32)"
      }
    ]
  },
  "FaRobot": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M320 0c17.7 0 32 14.3 32 32V96H472c39.8 0 72 32.2 72 72V440c0 39.8-32.2 72-72 72H168c-39.8 0-72-32.2-72-72V168c0-39.8 32.2-72 72-72H288V32c0-17.7 14.3-32 32-32zM208 384c-8.8 0-16 7.2-16 16s7.2 16 16 16h32c8.8 0 16-7.2 16-16s-7.2-16-16-16H208zm96 0c-8.8 0-16 7.2-16 16s7.2 16 16 16h32c8.8 0 16-7.2 16-16s-7.2-16-16-16H304zm96 0c-8.8 0-16 7.2-16 16s7.2 16 16 16h32c8.8 0 16-7.2 16-16s-7.2-16-16-16H400zM264 256a40 40 0 1 0 -80 0 40 40 0 1 0 80 0zm152 40a40 40 0 1 0 0-80 40 40 0 1 0 0 80zM48 224H64V416H48c-26.5 0-48-21.5-48-48V272c0-26.5 21.5-48 48-48zm544 0c26.5 0 48 21.5 48 48v96c0 26.5-21.5 48-48 48H576V224h16z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "FaCircleQuestion": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M256 512A256 256 0 1 0 256 0a256 256 0 1 0 0 512zM169.8 165.3c7.9-22.3 29.1-37.3 52.8-37.3h58.3c34.9 0 63.1 28.3 63.1 63.1c0 22.6-12.1 43.5-31.7 54.8L280 264.4c-.2 13-10.9 23.6-24 23.6c-13.3 0-24-10.7-24-24V250.5c0-8.6 4.6-16.5 12.1-20.8l44.3-25.4c4.7-2.7 7.6-7.7 7.6-13.1c0-8.4-6.8-15.1-15.1-15.1H222.6c-3.4 0-6.4 2.1-7.5 5.3l-.4 1.2c-4.4 12.5-18.2 19-30.6 14.6s-19-18.2-14.6-30.6l.4-1.2zM224 352a32 32 0 1 1 64 0 32 32 0 1 1 -64 0z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaTree": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M210.6 5.9L62 169.4c-3.9 4.2-6 9.8-6 15.5C56 197.7 66.3 208 79.1 208H104L30.6 281.4c-4.2 4.2-6.6 10-6.6 16C24 309.9 34.1 320 46.6 320H80L5.4 409.5C1.9 413.7 0 419 0 424.5c0 13 10.5 23.5 23.5 23.5H192v32c0 17.7 14.3 32 32 32s32-14.3 32-32V448H424.5c13 0 23.5-10.5 23.5-23.5c0-5.5-1.9-10.8-5.4-15L368 320h33.4c12.5 0 22.6-10.1 22.6-22.6c0-6-2.4-11.8-6.6-16L344 208h24.9c12.7 0 23.1-10.3 23.1-23.1c0-5.7-2.1-11.3-6-15.5L237.4 5.9C234 2.1 229.1 0 224 0s-10 2.1-13.4 5.9z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaGift": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M190.5 68.8L225.3 128H224 152c-22.1 0-40-17.9-40-40s17.9-40 40-40h2.2c14.9 0 28.8 7.9 36.3 20.8zM64 88c0 14.4 3.5 28 9.6 40H32c-17.7 0-32 14.3-32 32v64c0 17.7 14.3 32 32 32H480c17.7 0 32-14.3 32-32V160c0-17.7-14.3-32-32-32H438.4c6.1-12 9.6-25.6 9.6-40c0-48.6-39.4-88-88-88h-2.2c-31.9 0-61.5 16.9-77.7 44.4L256 85.5l-24.1-41C215.7 16.9 186.1 0 154.2 0H152C103.4 0 64 39.4 64 88zm336 0c0 22.1-17.9 40-40 40H288h-1.3l34.8-59.2C329.1 55.9 342.9 48 357.8 48H360c22.1 0 40 17.9 40 40zM32 288V464c0 26.5 21.5 48 48 48H224V288H32zM288 512H432c26.5 0 48-21.5 48-48V288H288V512z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaFire": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M159.3 5.4c7.8-7.3 19.9-7.2 27.7 .1c27.6 25.9 53.5 53.8 77.7 84c11-14.4 23.5-30.1 37-42.9c7.9-7.4 20.1-7.4 28 .1c34.6 33 63.9 76.6 84.5 118c20.3 40.8 33.8 82.5 33.8 111.9C448 404.2 348.2 512 224 512C98.4 512 0 404.1 0 276.5c0-38.4 17.8-85.3 45.4-131.7C73.3 97.7 112.7 48.6 159.3 5.4zM225.7 416c25.3 0 47.7-7 68.8-21c42.1-29.4 53.4-88.2 28.1-134.4c-4.5-9-16-9.6-22.5-2l-25.2 29.3c-6.6 7.6-18.5 7.4-24.7-.5c-16.5-21-46-58.5-62.8-79.8c-6.3-8-18.3-8.1-24.7-.1c-33.8 42.5-50.8 69.3-50.8 99.4C112 375.4 162.6 416 225.7 416z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaFeatherPointed": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M278.5 215.6L23 471c-9.4 9.4-9.4 24.6 0 33.9s24.6 9.4 33.9 0l74.8-74.8c7.4 4.6 15.3 8.2 23.8 10.5C200.3 452.8 270 454.5 338 409.4c12.2-8.1 5.8-25.4-8.8-25.4l-16.1 0c-5.1 0-9.2-4.1-9.2-9.2c0-4.1 2.7-7.6 6.5-8.8l97.7-29.3c3.4-1 6.4-3.1 8.4-6.1c4.4-6.4 8.6-12.9 12.6-19.6c6.2-10.3-1.5-23-13.5-23l-38.6 0c-5.1 0-9.2-4.1-9.2-9.2c0-4.1 2.7-7.6 6.5-8.8l80.9-24.3c4.6-1.4 8.4-4.8 10.2-9.3C494.5 163 507.8 86.1 511.9 36.8c.8-9.9-3-19.6-10-26.6s-16.7-10.8-26.6-10C391.5 7 228.5 40.5 137.4 131.6C57.3 211.7 56.7 302.3 71.3 356.4c2.1 7.9 12 9.6 17.8 3.8L253.6 195.8c6.2-6.2 16.4-6.2 22.6 0c5.4 5.4 6.1 13.6 2.2 19.8z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaLayerGroup": {
    "viewBox": "0 0 576 576",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M264.5 5.2c14.9-6.9 32.1-6.9 47 0l218.6 101c8.5 3.9 13.9 12.4 13.9 21.8s-5.4 17.9-13.9 21.8l-218.6 101c-14.9 6.9-32.1 6.9-47 0L45.9 149.8C37.4 145.8 32 137.3 32 128s5.4-17.9 13.9-21.8L264.5 5.2zM476.9 209.6l53.2 24.6c8.5 3.9 13.9 12.4 13.9 21.8s-5.4 17.9-13.9 21.8l-218.6 101c-14.9 6.9-32.1 6.9-47 0L45.9 277.8C37.4 273.8 32 265.3 32 256s5.4-17.9 13.9-21.8l53.2-24.6 152 70.2c23.4 10.8 50.4 10.8 73.8 0l152-70.2zm-152 198.2l152-70.2 53.2 24.6c8.5 3.9 13.9 12.4 13.9 21.8s-5.4 17.9-13.9 21.8l-218.6 101c-14.9 6.9-32.1 6.9-47 0L45.9 405.8C37.4 401.8 32 393.3 32 384s5.4-17.9 13.9-21.8l53.2-24.6 152 70.2c23.4 10.8 50.4 10.8 73.8 0z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 32)"
      }
    ]
  },
  "FaCloud": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M0 336c0 79.5 64.5 144 144 144H512c70.7 0 128-57.3 128-128c0-61.9-44-113.6-102.4-125.4c4.1-10.7 6.4-22.4 6.4-34.6c0-53-43-96-96-96c-19.7 0-38.1 6-53.3 16.2C367 64.2 315.3 32 256 32C167.6 32 96 103.6 96 192c0 2.7 .1 5.4 .2 8.1C40.2 219.8 0 273.2 0 336z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "FaTag": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M0 80V229.5c0 17 6.7 33.3 18.7 45.3l176 176c25 25 65.5 25 90.5 0L418.7 317.3c25-25 25-65.5 0-90.5l-176-176c-12-12-28.3-18.7-45.3-18.7H48C21.5 32 0 53.5 0 80zm112 32a32 32 0 1 1 0 64 32 32 0 1 1 0-64z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaBolt": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M349.4 44.6c5.9-13.7 1.5-29.7-10.6-38.5s-28.6-8-39.9 1.8l-256 224c-10 8.8-13.6 22.9-8.9 35.3S50.7 288 64 288H175.5L98.6 467.4c-5.9 13.7-1.5 29.7 10.6 38.5s28.6 8 39.9-1.8l256-224c10-8.8 13.6-22.9 8.9-35.3s-16.6-20.7-30-20.7H272.5L349.4 44.6z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(32 0)"
      }
    ]
  },
  "FaStar": {
    "viewBox": "0 0 576 576",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M316.9 18C311.6 7 300.4 0 288.1 0s-23.4 7-28.8 18L195 150.3 51.4 171.5c-12 1.8-22 10.2-25.7 21.7s-.7 24.2 7.9 32.7L137.8 329 113.2 474.7c-2 12 3 24.2 12.9 31.3s23 8 33.8 2.3l128.3-68.5 128.3 68.5c10.8 5.7 23.9 4.9 33.8-2.3s14.9-19.3 12.9-31.3L438.5 329 542.7 225.9c8.6-8.5 11.7-21.2 7.9-32.7s-13.7-19.9-25.7-21.7L381.2 150.3 316.9 18z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 32)"
      }
    ]
  },
  "FaShieldHalved": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M256 0c4.6 0 9.2 1 13.4 2.9L457.7 82.8c22 9.3 38.4 31 38.3 57.2c-.5 99.2-41.3 280.7-213.6 363.2c-16.7 8-36.1 8-52.8 0C57.3 420.7 16.5 239.2 16 140c-.1-26.2 16.3-47.9 38.3-57.2L242.7 2.9C246.8 1 251.4 0 256 0zm0 66.8V444.8C394 378 431.1 230.1 432 141.4L256 66.8l0 0z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaServer": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M64 32C28.7 32 0 60.7 0 96v64c0 35.3 28.7 64 64 64H448c35.3 0 64-28.7 64-64V96c0-35.3-28.7-64-64-64H64zm280 72a24 24 0 1 1 0 48 24 24 0 1 1 0-48zm48 24a24 24 0 1 1 48 0 24 24 0 1 1 -48 0zM64 288c-35.3 0-64 28.7-64 64v64c0 35.3 28.7 64 64 64H448c35.3 0 64-28.7 64-64V352c0-35.3-28.7-64-64-64H64zm280 72a24 24 0 1 1 0 48 24 24 0 1 1 0-48zm56 24a24 24 0 1 1 48 0 24 24 0 1 1 -48 0z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaFilm": {
    "viewBox": "0 0 512 512",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M0 96C0 60.7 28.7 32 64 32H448c35.3 0 64 28.7 64 64V416c0 35.3-28.7 64-64 64H64c-35.3 0-64-28.7-64-64V96zM48 368v32c0 8.8 7.2 16 16 16H96c8.8 0 16-7.2 16-16V368c0-8.8-7.2-16-16-16H64c-8.8 0-16 7.2-16 16zm368-16c-8.8 0-16 7.2-16 16v32c0 8.8 7.2 16 16 16h32c8.8 0 16-7.2 16-16V368c0-8.8-7.2-16-16-16H416zM48 240v32c0 8.8 7.2 16 16 16H96c8.8 0 16-7.2 16-16V240c0-8.8-7.2-16-16-16H64c-8.8 0-16 7.2-16 16zm368-16c-8.8 0-16 7.2-16 16v32c0 8.8 7.2 16 16 16h32c8.8 0 16-7.2 16-16V240c0-8.8-7.2-16-16-16H416zM48 112v32c0 8.8 7.2 16 16 16H96c8.8 0 16-7.2 16-16V112c0-8.8-7.2-16-16-16H64c-8.8 0-16 7.2-16 16zM416 96c-8.8 0-16 7.2-16 16v32c0 8.8 7.2 16 16 16h32c8.8 0 16-7.2 16-16V112c0-8.8-7.2-16-16-16H416zM160 128v64c0 17.7 14.3 32 32 32H320c17.7 0 32-14.3 32-32V128c0-17.7-14.3-32-32-32H192c-17.7 0-32 14.3-32 32zm32 160c-17.7 0-32 14.3-32 32v64c0 17.7 14.3 32 32 32H320c17.7 0 32-14.3 32-32V320c0-17.7-14.3-32-32-32H192z",
        "fill": "currentColor",
        "stroke": "none"
      }
    ]
  },
  "FaGamepad": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M192 64C86 64 0 150 0 256S86 448 192 448H448c106 0 192-86 192-192s-86-192-192-192H192zM496 168a40 40 0 1 1 0 80 40 40 0 1 1 0-80zM392 304a40 40 0 1 1 80 0 40 40 0 1 1 -80 0zM168 200c0-13.3 10.7-24 24-24s24 10.7 24 24v32h32c13.3 0 24 10.7 24 24s-10.7 24-24 24H216v32c0 13.3-10.7 24-24 24s-24-10.7-24-24V280H136c-13.3 0-24-10.7-24-24s10.7-24 24-24h32V200z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "QrCode": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 3 H9 V9 H3 Z M15 3 H21 V9 H15 Z M3 15 H9 V21 H3 Z M14 14 H17 M20 14 V17 M14 18 V21 M17 20 H21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "FaGraduationCap": {
    "viewBox": "0 0 640 640",
    "category": "fontawesome-official",
    "paths": [
      {
        "d": "M320 32c-8.1 0-16.1 1.4-23.7 4.1L15.8 137.4C6.3 140.9 0 149.9 0 160s6.3 19.1 15.8 22.6l57.9 20.9C57.3 229.3 48 259.8 48 291.9v28.1c0 28.4-10.8 57.7-22.3 80.8c-6.5 13-13.9 25.8-22.5 37.6C0 442.7-.9 448.3 .9 453.4s6 8.9 11.2 10.2l64 16c4.2 1.1 8.7 .3 12.4-2s6.3-6.1 7.1-10.4c8.6-42.8 4.3-81.2-2.1-108.7C90.3 344.3 86 329.8 80 316.5V291.9c0-30.2 10.2-58.7 27.9-81.5c12.9-15.5 29.6-28 49.2-35.7l157-61.7c8.2-3.2 17.5 .8 20.7 9s-.8 17.5-9 20.7l-157 61.7c-12.4 4.9-23.3 12.4-32.2 21.6l159.6 57.6c7.6 2.7 15.6 4.1 23.7 4.1s16.1-1.4 23.7-4.1L624.2 182.6c9.5-3.4 15.8-12.5 15.8-22.6s-6.3-19.1-15.8-22.6L343.7 36.1C336.1 33.4 328.1 32 320 32zM128 408c0 35.3 86 72 192 72s192-36.7 192-72L496.7 262.6 354.5 314c-11.1 4-22.8 6-34.5 6s-23.5-2-34.5-6L143.3 262.6 128 408z",
        "fill": "currentColor",
        "stroke": "none",
        "transform": "translate(0 64)"
      }
    ]
  },
  "ChevronLeft": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M15 18 L9 12 L15 6",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Pin": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 17 V22 M9 10.76 A2 2 0 0 1 7.89 12.55 L6.1 13.45 C5.42 13.79 5 14.48 5 15.24 V17 H19 V15.24 C19 14.48 18.58 13.79 17.9 13.45 L16.11 12.55 A2 2 0 0 1 15 10.76 V6 H16 A1 1 0 0 0 17 5 V4 A1 1 0 0 0 16 3 H8 A1 1 0 0 0 7 4 V5 A1 1 0 0 0 8 6 H9 Z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "PinFilled": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9 10.76 A2 2 0 0 1 7.89 12.55 L6.1 13.45 C5.42 13.79 5 14.48 5 15.24 V17 H19 V15.24 C19 14.48 18.58 13.79 17.9 13.45 L16.11 12.55 A2 2 0 0 1 15 10.76 V6 H16 A1 1 0 0 0 17 5 V4 A1 1 0 0 0 16 3 H8 A1 1 0 0 0 7 4 V5 A1 1 0 0 0 8 6 H9 Z",
        "fill": "currentColor",
        "stroke": "currentColor",
        "strokeWidth": 1.6,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      },
      {
        "d": "M12 17 V22",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Wrench": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "CheckCircle": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M21 12 C21 16.97 16.97 21 12 21 C7.03 21 3 16.97 3 12 C3 7.03 7.03 3 12 3 C16.97 3 21 7.03 21 12 Z M8.5 12.3 L10.9 14.7 L15.8 9.6",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "CheckCircleFilled": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M12 2 C6.48 2 2 6.48 2 12 C2 17.52 6.48 22 12 22 C17.52 22 22 17.52 22 12 C22 6.48 17.52 2 12 2 Z M10.6 16.2 L6.9 12.5 A0.9 0.9 0 0 1 8.17 11.23 L10.6 13.66 L15.83 8.43 A0.9 0.9 0 0 1 17.1 9.7 L10.6 16.2 Z",
        "fill": "currentColor",
        "fillRule": "evenodd",
        "clipRule": "evenodd",
        "stroke": "none"
      }
    ]
  },
  "Archive": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3 4 H21 V8 H3 Z M5 8 V19 C5 20.1 5.9 21 7 21 H17 C18.1 21 19 20.1 19 19 V8 M10 12 H14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Mail": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M4 5 H20 C21.1 5 22 5.9 22 7 V17 C22 18.1 21.1 19 20 19 H4 C2.9 19 2 18.1 2 17 V7 C2 5.9 2.9 5 4 5 Z M22 7 L12 13 L2 7",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "UserPlus": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M16 21 V19 C16 16.79 14.21 15 12 15 H6 C3.79 15 2 16.79 2 19 V21 M9 11 C11.21 11 13 9.21 13 7 C13 4.79 11.21 3 9 3 C6.79 3 5 4.79 5 7 C5 9.21 6.79 11 9 11 Z M19 8 V14 M16 11 H22",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Copy": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M9 9 H19 C20.1 9 21 9.9 21 11 V19 C21 20.1 20.1 21 19 21 H9 C7.9 21 7 20.1 7 19 V11 C7 9.9 7.9 9 9 9 Z M5 15 H4 C2.9 15 2 14.1 2 13 V5 C2 3.9 2.9 3 4 3 H13 C14.1 3 15 3.9 15 5 V6",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "TypeAa": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M3.5 19 L8.5 6 L13.5 19 M5.3 14.5 H11.7 M16.2 11.5 C16.9 10.7 17.9 10.3 19 10.3 C20.6 10.3 21.5 11.3 21.5 12.9 V19 M21.5 14.5 H18.6 C16.9 14.5 15.8 15.3 15.8 16.8 C15.8 18.1 16.8 19 18.3 19 C19.7 19 20.9 18.2 21.5 17.1",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "DesktopMonitor": {
    "viewBox": "0 0 24 24",
    "category": "desktop-platform",
    "paths": [
      {
        "d": "M4 4 H20 C21.1 4 22 4.9 22 6 V15 C22 16.1 21.1 17 20 17 H4 C2.9 17 2 16.1 2 15 V6 C2 4.9 2.9 4 4 4 Z M8 21 H16 M12 17 V21",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ZoomIn": {
    "viewBox": "0 0 24 24",
    "category": "desktop-platform",
    "paths": [
      {
        "d": "M11 19 C15.42 19 19 15.42 19 11 C19 6.58 15.42 3 11 3 C6.58 3 3 6.58 3 11 C3 15.42 6.58 19 11 19 Z M21 21 L16.65 16.65 M11 8 V14 M8 11 H14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ZoomOut": {
    "viewBox": "0 0 24 24",
    "category": "desktop-platform",
    "paths": [
      {
        "d": "M11 19 C15.42 19 19 15.42 19 11 C19 6.58 15.42 3 11 3 C6.58 3 3 6.58 3 11 C3 15.42 6.58 19 11 19 Z M21 21 L16.65 16.65 M8 11 H14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Maximize": {
    "viewBox": "0 0 24 24",
    "category": "desktop-platform",
    "paths": [
      {
        "d": "M15 3 H21 V9 M9 21 H3 V15 M21 3 L14 10 M3 21 L10 14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "Minimize": {
    "viewBox": "0 0 24 24",
    "category": "desktop-platform",
    "paths": [
      {
        "d": "M4 14 H10 V20 M20 10 H14 V4 M14 10 L21 3 M3 21 L10 14",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.85,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "ColumnsSplit": {
    "viewBox": "0 0 24 24",
    "category": "desktop-platform",
    "paths": [
      {
        "d": "M4 4 H20 C21.1 4 22 4.9 22 6 V18 C22 19.1 21.1 20 20 20 H4 C2.9 20 2 19.1 2 18 V6 C2 4.9 2.9 4 4 4 Z M12 4 V20",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  },
  "FileUpload": {
    "viewBox": "0 0 24 24",
    "category": "lindo-line",
    "paths": [
      {
        "d": "M14 2 H6 C4.9 2 4 2.9 4 4 V20 C4 21.1 4.9 22 6 22 H18 C19.1 22 20 21.1 20 20 V8 Z M14 2 V8 H20 M12 18 V11.5 M9 14.5 L12 11.5 L15 14.5",
        "fill": "none",
        "stroke": "currentColor",
        "strokeWidth": 1.8,
        "strokeLinecap": "round",
        "strokeLinejoin": "round"
      }
    ]
  }
} as const satisfies Record<string, IconDef>;

export type LinDoIconName = keyof typeof LINDO_ICON_DEFS;

function createLinDoIcon(name: LinDoIconName): React.FC<LinDoIconProps> {
  const def: IconDef = LINDO_ICON_DEFS[name];
  const Component: React.FC<LinDoIconProps> = React.memo(({ size = 16, title, className = '', style, ...rest }) => (
    <svg
      width={size}
      height={size}
      viewBox={def.viewBox}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={title ? undefined : "true"}
      className={`inline-block shrink-0 select-none ${className}`}
      style={style}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {def.paths.map((p, idx) => (
        <path
          key={idx}
          d={p.d}
          fill={p.fill}
          fillOpacity={p.fillOpacity}
          fillRule={p.fillRule}
          clipRule={p.clipRule}
          stroke={p.stroke}
          strokeWidth={p.strokeWidth}
          strokeLinecap={p.strokeLinecap}
          strokeLinejoin={p.strokeLinejoin}
          transform={p.transform}
        />
      ))}
    </svg>
  ));
  Component.displayName = `LinDoIcon(${name})`;
  return Component;
}

export const LinDoIcons = {
  Home: createLinDoIcon("Home"),
  HomeSelected: createLinDoIcon("HomeSelected"),
  Compass: createLinDoIcon("Compass"),
  CompassSelected: createLinDoIcon("CompassSelected"),
  Plus: createLinDoIcon("Plus"),
  Minus: createLinDoIcon("Minus"),
  Inbox: createLinDoIcon("Inbox"),
  Bell: createLinDoIcon("Bell"),
  BellSelected: createLinDoIcon("BellSelected"),
  User: createLinDoIcon("User"),
  UserSelected: createLinDoIcon("UserSelected"),
  Search: createLinDoIcon("Search"),
  LayoutCards: createLinDoIcon("LayoutCards"),
  LayoutCompact: createLinDoIcon("LayoutCompact"),
  PanelLeftClose: createLinDoIcon("PanelLeftClose"),
  PanelLeftOpen: createLinDoIcon("PanelLeftOpen"),
  Sidebar: createLinDoIcon("Sidebar"),
  PanelTop: createLinDoIcon("PanelTop"),
  Heart: createLinDoIcon("Heart"),
  HeartFilled: createLinDoIcon("HeartFilled"),
  MessageCircle: createLinDoIcon("MessageCircle"),
  Bookmark: createLinDoIcon("Bookmark"),
  BookmarkFilled: createLinDoIcon("BookmarkFilled"),
  Smile: createLinDoIcon("Smile"),
  Reply: createLinDoIcon("Reply"),
  Quote: createLinDoIcon("Quote"),
  ArrowLeft: createLinDoIcon("ArrowLeft"),
  Close: createLinDoIcon("Close"),
  MoreHoriz: createLinDoIcon("MoreHoriz"),
  Edit: createLinDoIcon("Edit"),
  Trash: createLinDoIcon("Trash"),
  Link: createLinDoIcon("Link"),
  Globe: createLinDoIcon("Globe"),
  Refresh: createLinDoIcon("Refresh"),
  Download: createLinDoIcon("Download"),
  Image: createLinDoIcon("Image"),
  Paperclip: createLinDoIcon("Paperclip"),
  AtSign: createLinDoIcon("AtSign"),
  Heading: createLinDoIcon("Heading"),
  Bold: createLinDoIcon("Bold"),
  Italic: createLinDoIcon("Italic"),
  Code: createLinDoIcon("Code"),
  Terminal: createLinDoIcon("Terminal"),
  ListBullet: createLinDoIcon("ListBullet"),
  CheckSquare: createLinDoIcon("CheckSquare"),
  Table: createLinDoIcon("Table"),
  BarChartPoll: createLinDoIcon("BarChartPoll"),
  EyeOff: createLinDoIcon("EyeOff"),
  Undo: createLinDoIcon("Undo"),
  Redo: createLinDoIcon("Redo"),
  ChevronRight: createLinDoIcon("ChevronRight"),
  ChevronDown: createLinDoIcon("ChevronDown"),
  ChevronUp: createLinDoIcon("ChevronUp"),
  Check: createLinDoIcon("Check"),
  Settings: createLinDoIcon("Settings"),
  HistoryClock: createLinDoIcon("HistoryClock"),
  FileText: createLinDoIcon("FileText"),
  Calendar: createLinDoIcon("Calendar"),
  Users: createLinDoIcon("Users"),
  AwardBadge: createLinDoIcon("AwardBadge"),
  Gift: createLinDoIcon("Gift"),
  AppsGrid: createLinDoIcon("AppsGrid"),
  KanbanBoard: createLinDoIcon("KanbanBoard"),
  Sparkles: createLinDoIcon("Sparkles"),
  Layers: createLinDoIcon("Layers"),
  BookOpen: createLinDoIcon("BookOpen"),
  Coffee: createLinDoIcon("Coffee"),
  Lock: createLinDoIcon("Lock"),
  InfoCircle: createLinDoIcon("InfoCircle"),
  Sun: createLinDoIcon("Sun"),
  Moon: createLinDoIcon("Moon"),
  LogOut: createLinDoIcon("LogOut"),
  Flame: createLinDoIcon("Flame"),
  Palette: createLinDoIcon("Palette"),
  Sliders: createLinDoIcon("Sliders"),
  ExternalLink: createLinDoIcon("ExternalLink"),
  ArrowRight: createLinDoIcon("ArrowRight"),
  ShieldCheck: createLinDoIcon("ShieldCheck"),
  Flag: createLinDoIcon("Flag"),
  AlertTriangle: createLinDoIcon("AlertTriangle"),
  WifiSpeed: createLinDoIcon("WifiSpeed"),
  BoostRocket: createLinDoIcon("BoostRocket"),
  Rocket: createLinDoIcon("Rocket"),
  ThumbUp: createLinDoIcon("ThumbUp"),
  Crown: createLinDoIcon("Crown"),
  Trophy: createLinDoIcon("Trophy"),
  VerifiedBadge: createLinDoIcon("VerifiedBadge"),
  Seedling: createLinDoIcon("Seedling"),
  Bolt: createLinDoIcon("Bolt"),
  Star: createLinDoIcon("Star"),
  Bug: createLinDoIcon("Bug"),
  Coins: createLinDoIcon("Coins"),
  Eye: createLinDoIcon("Eye"),
  Share: createLinDoIcon("Share"),
  ShoppingBag: createLinDoIcon("ShoppingBag"),
  Megaphone: createLinDoIcon("Megaphone"),
  CpuChip: createLinDoIcon("CpuChip"),
  Anchor: createLinDoIcon("Anchor"),
  CloudServer: createLinDoIcon("CloudServer"),
  AppleLogo: createLinDoIcon("AppleLogo"),
  Send: createLinDoIcon("Send"),
  FaCode: createLinDoIcon("FaCode"),
  FaSeedling: createLinDoIcon("FaSeedling"),
  FaShareNodes: createLinDoIcon("FaShareNodes"),
  FaHardDrive: createLinDoIcon("FaHardDrive"),
  FaBook: createLinDoIcon("FaBook"),
  FaBriefcase: createLinDoIcon("FaBriefcase"),
  FaBookOpenReader: createLinDoIcon("FaBookOpenReader"),
  FaNewspaper: createLinDoIcon("FaNewspaper"),
  FaRss: createLinDoIcon("FaRss"),
  FaPiggyBank: createLinDoIcon("FaPiggyBank"),
  FaDroplet: createLinDoIcon("FaDroplet"),
  FaHurricane: createLinDoIcon("FaHurricane"),
  FaComments: createLinDoIcon("FaComments"),
  FaBullhorn: createLinDoIcon("FaBullhorn"),
  FaAward: createLinDoIcon("FaAward"),
  FaUsers: createLinDoIcon("FaUsers"),
  FaClone: createLinDoIcon("FaClone"),
  FaLock: createLinDoIcon("FaLock"),
  FaFaucet: createLinDoIcon("FaFaucet"),
  FaStore: createLinDoIcon("FaStore"),
  FaRocket: createLinDoIcon("FaRocket"),
  FaCoins: createLinDoIcon("FaCoins"),
  FaLightbulb: createLinDoIcon("FaLightbulb"),
  FaWater: createLinDoIcon("FaWater"),
  FaRobot: createLinDoIcon("FaRobot"),
  FaCircleQuestion: createLinDoIcon("FaCircleQuestion"),
  FaTree: createLinDoIcon("FaTree"),
  FaGift: createLinDoIcon("FaGift"),
  FaFire: createLinDoIcon("FaFire"),
  FaFeatherPointed: createLinDoIcon("FaFeatherPointed"),
  FaLayerGroup: createLinDoIcon("FaLayerGroup"),
  FaCloud: createLinDoIcon("FaCloud"),
  FaTag: createLinDoIcon("FaTag"),
  FaBolt: createLinDoIcon("FaBolt"),
  FaStar: createLinDoIcon("FaStar"),
  FaShieldHalved: createLinDoIcon("FaShieldHalved"),
  FaServer: createLinDoIcon("FaServer"),
  FaFilm: createLinDoIcon("FaFilm"),
  FaGamepad: createLinDoIcon("FaGamepad"),
  QrCode: createLinDoIcon("QrCode"),
  FaGraduationCap: createLinDoIcon("FaGraduationCap"),
  ChevronLeft: createLinDoIcon("ChevronLeft"),
  Pin: createLinDoIcon("Pin"),
  PinFilled: createLinDoIcon("PinFilled"),
  Wrench: createLinDoIcon("Wrench"),
  CheckCircle: createLinDoIcon("CheckCircle"),
  CheckCircleFilled: createLinDoIcon("CheckCircleFilled"),
  Archive: createLinDoIcon("Archive"),
  Mail: createLinDoIcon("Mail"),
  UserPlus: createLinDoIcon("UserPlus"),
  Copy: createLinDoIcon("Copy"),
  TypeAa: createLinDoIcon("TypeAa"),
  DesktopMonitor: createLinDoIcon("DesktopMonitor"),
  ZoomIn: createLinDoIcon("ZoomIn"),
  ZoomOut: createLinDoIcon("ZoomOut"),
  Maximize: createLinDoIcon("Maximize"),
  Minimize: createLinDoIcon("Minimize"),
  ColumnsSplit: createLinDoIcon("ColumnsSplit"),
  FileUpload: createLinDoIcon("FileUpload"),
} as const;

/* =========================================================================
 * Shared Official LINUX DO Category & Tag Visual Resolvers
 * 1:1 aligned with Mobile `LinDoApp.kt` (`resolveOfficialCategoryVisual` / `resolveOfficialTagVisual`)
 * ========================================================================= */

export interface OfficialCategoryVisual {
  Icon: React.FC<LinDoIconProps>;
  color: string;
  restricted: boolean;
  displayLabel: string;
}

export function resolveOfficialCategoryVisual(
  categoryName?: string | null,
  fallbackColor?: string | null,
  iconNameOverride?: string | null,
  restrictedOverride?: boolean | null
): OfficialCategoryVisual {
  const raw = (categoryName || "").trim();
  const displayLabel = raw.replace(/,\s*/g, " · ").trim();
  const base = raw.split(",")[0].trim();
  const iconKey = (iconNameOverride || "").toLowerCase();
  const restricted =
    restrictedOverride ??
    (/lv\s*[123]/i.test(raw) || base.includes("深海") || base.includes("幽域") || base.includes("虫洞"));

  let Icon: React.FC<LinDoIconProps> = LinDoIcons.FaCode;
  let color = fallbackColor || "#32C3C3";

  if (iconKey === "code" || base.includes("开发")) {
    Icon = LinDoIcons.FaCode;
    color = "#32C3C3";
  } else if (iconKey === "droplet" || base.includes("搞七") || base.includes("日常")) {
    Icon = LinDoIcons.FaDroplet;
    color = "#3AB54A";
  } else if (iconKey === "piggy-bank" || base.includes("福利") || base.includes("羊毛")) {
    Icon = LinDoIcons.FaPiggyBank;
    color = "#E45735";
  } else if (iconKey === "square-share-nodes" || base.includes("资源荟萃")) {
    Icon = LinDoIcons.FaShareNodes;
    color = "#12A89D";
  } else if (iconKey === "hard-drive" || base.includes("网盘")) {
    Icon = LinDoIcons.FaHardDrive;
    color = "#16B176";
  } else if (iconKey === "book" || base.includes("文档")) {
    Icon = LinDoIcons.FaBook;
    color = "#9CB6C4";
  } else if (iconKey === "briefcase" || base.includes("非我") || base.includes("招聘")) {
    Icon = LinDoIcons.FaBriefcase;
    color = "#A8C6FE";
  } else if (iconKey === "book-open-reader" || base.includes("读书")) {
    Icon = LinDoIcons.FaBookOpenReader;
    color = "#E0D900";
  } else if (iconKey === "newspaper" || base.includes("快讯") || base.includes("前沿")) {
    Icon = LinDoIcons.FaNewspaper;
    color = "#BB8FCE";
  } else if (iconKey === "rss" || base.includes("记忆")) {
    Icon = LinDoIcons.FaRss;
    color = "#F7941D";
  } else if (iconKey === "seedling" || base.includes("国产")) {
    Icon = LinDoIcons.FaSeedling;
    color = "#D12C25";
  } else if (iconKey === "hurricane" || base.includes("虫洞") || base.includes("广场")) {
    Icon = LinDoIcons.FaHurricane;
    color = "#FF00F7";
  } else if (iconKey === "comments" || base.includes("运营") || base.includes("反馈")) {
    Icon = LinDoIcons.FaComments;
    color = "#808281";
  } else if (iconKey === "bullhorn" || base.includes("公告")) {
    Icon = LinDoIcons.FaBullhorn;
    color = "#F1592A";
  } else if (iconKey === "award" || base.includes("悬赏")) {
    Icon = LinDoIcons.FaAward;
    color = "#C4B512";
  } else if (iconKey === "users" || base.includes("活动")) {
    Icon = LinDoIcons.FaUsers;
    color = "#38571A";
  } else if (iconKey === "clone" || base.includes("模板")) {
    Icon = LinDoIcons.FaClone;
    color = "#04A407";
  } else if (iconKey === "store" || base.includes("跳蚤") || base.includes("市场")) {
    Icon = LinDoIcons.FaStore;
    color = "#ED207B";
  } else if (iconKey === "rocket" || base.includes("扬帆") || base.includes("起航")) {
    Icon = LinDoIcons.FaRocket;
    color = "#F7941D";
  } else if (iconKey === "coins" || base.includes("积分") || base.includes("乐园")) {
    Icon = LinDoIcons.FaCoins;
    color = "#E0D900";
  } else if (iconKey === "lightbulb" || base.includes("孵化")) {
    Icon = LinDoIcons.FaLightbulb;
    color = "#F7941D";
  } else if (iconKey === "water" || base.includes("深海") || base.includes("幽域")) {
    Icon = LinDoIcons.FaWater;
    color = "#12A89D";
  }

  return { Icon, color, restricted, displayLabel };
}

const AI_TAG_SET = new Set([
  "ai",
  "chatgpt",
  "claude",
  "claudecode",
  "gemini",
  "openai",
  "deepseek",
  "codex",
  "cursor",
  "mcp",
  "antigravity",
]);

export function resolveOfficialTagVisual(
  tagName: string
): { Icon: React.FC<LinDoIconProps>; color: string } | null {
  const clean = tagName.trim().replace(/^#+/, "").trim();
  const lower = clean.toLowerCase();
  if (clean === "纯水" || clean.includes("水")) {
    return { Icon: LinDoIcons.FaFaucet, color: "#F7941D" };
  }
  if (clean === "快问快答" || clean.includes("问答") || clean.includes("求助")) {
    return { Icon: LinDoIcons.FaCircleQuestion, color: "#32C3C3" };
  }
  if (clean === "人工智能" || AI_TAG_SET.has(lower)) {
    return { Icon: LinDoIcons.FaRobot, color: "#A8C6FE" };
  }
  if (clean === "公告" || clean.includes("站务")) {
    return { Icon: LinDoIcons.FaBullhorn, color: "#F1592A" };
  }
  if (clean === "原创") {
    return { Icon: LinDoIcons.FaFeatherPointed, color: "#3AB54A" };
  }
  if (
    clean === "抽奖" ||
    clean.includes("福利") ||
    clean.includes("公益") ||
    clean.includes("羊毛")
  ) {
    return { Icon: LinDoIcons.FaGift, color: "#E45735" };
  }
  if (clean === "精华神帖" || clean.includes("精华")) {
    return { Icon: LinDoIcons.FaFire, color: "#F59E0B" };
  }
  if (clean === "集中帖" || clean.includes("合集")) {
    return { Icon: LinDoIcons.FaLayerGroup, color: "#12A89D" };
  }
  if (clean === "树洞" || clean === "情感" || clean === "病友") {
    return { Icon: LinDoIcons.FaTree, color: "#16B176" };
  }
  if (clean.includes("网盘") || clean.includes("夸克") || clean.includes("云盘")) {
    return { Icon: LinDoIcons.FaCloud, color: "#38BDF8" };
  }
  if (
    clean === "软件开发" ||
    clean === "配置优化" ||
    clean.includes("开源") ||
    clean === "教程" ||
    clean === "软件调试" ||
    lower === "linux"
  ) {
    return { Icon: LinDoIcons.FaCode, color: "#32C3C3" };
  }
  if (clean === "网络安全") {
    return { Icon: LinDoIcons.FaShieldHalved, color: "#10B981" };
  }
  if (["vps", "nas", "pt", "docker"].includes(lower) || clean.includes("服务")) {
    return { Icon: LinDoIcons.FaServer, color: "#60A5FA" };
  }
  if (["影视", "电影", "动漫"].includes(clean)) {
    return { Icon: LinDoIcons.FaFilm, color: "#BB8FCE" };
  }
  if (clean === "游戏") {
    return { Icon: LinDoIcons.FaGamepad, color: "#F472B6" };
  }
  if (["读书", "书籍"].includes(clean)) {
    return { Icon: LinDoIcons.FaBook, color: "#E0D900" };
  }
  if (["职场", "求职"].includes(clean)) {
    return { Icon: LinDoIcons.FaBriefcase, color: "#A8C6FE" };
  }
  if (clean === "金融经济" || lower === "aff") {
    return { Icon: LinDoIcons.FaCoins, color: "#FADB14" };
  }
  return null;
}

export const LinDoCategoryBadge: React.FC<{
  name?: string | null;
  fallbackColor?: string | null;
  iconName?: string | null;
  restricted?: boolean | null;
  iconSize?: number;
  className?: string;
}> = React.memo(({ name, fallbackColor, iconName, restricted, iconSize = 12.5, className = '' }) => {
  if (!name) return null;
  const vis = resolveOfficialCategoryVisual(name, fallbackColor, iconName, restricted);
  const CatIcon = vis.Icon;
  return (
    <span
      className={`lindo-category-badge inline-flex shrink-0 items-center gap-[4px] font-normal leading-none ${className}`}
      style={{ color: "var(--ink-secondary)" }}
    >
      <CatIcon size={iconSize} className="lindo-category-icon" style={{ color: vis.color }} />
      {vis.restricted ? (
        <LinDoIcons.FaLock
          size={Math.round(iconSize * 0.85 * 10) / 10}
          style={{ color: "var(--ink-tertiary)" }}
        />
      ) : null}
      <span>{vis.displayLabel}</span>
    </span>
  );
});

export const LinDoTopicTagChip: React.FC<{
  tag: string;
  compact?: boolean;
  onClick?: (e: React.MouseEvent) => void;
}> = React.memo(({ tag, compact = false, onClick }) => {
  const clean = tag.trim().replace(/^#+/, "").trim();
  if (!clean) return null;
  const vis = resolveOfficialTagVisual(clean);
  const TagIcon = vis ? vis.Icon : LinDoIcons.FaTag;
  const iconSize = compact ? (vis ? 10 : 8.8) : vis ? 10.5 : 9.2;
  return (
    <span
      onClick={onClick}
      className={`lindo-tag-chip inline-flex shrink-0 items-center gap-[3.5px] rounded-[4px] ${
        compact ? "h-[19px] px-[5px] text-[10.8px]" : "h-[21px] px-[6px] text-[11.2px]"
      } font-normal leading-none ${onClick ? "cursor-pointer hover:opacity-80" : ""}`}
      style={{
        backgroundColor: "var(--tonal-pill)",
        color: "var(--ink-secondary)",
      }}
    >
      <TagIcon
        size={iconSize}
        className="lindo-tag-icon"
        style={{ color: vis ? vis.color : "var(--ink-tertiary)" }}
      />
      <span className="truncate max-w-[112px]">{clean}</span>
    </span>
  );
});
