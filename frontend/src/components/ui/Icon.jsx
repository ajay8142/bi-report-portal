import AccountBalanceOutlined from '@mui/icons-material/AccountBalanceOutlined';
import AddOutlined from '@mui/icons-material/AddOutlined';
import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import AssignmentOutlined from '@mui/icons-material/AssignmentOutlined';
import BarChartOutlined from '@mui/icons-material/BarChartOutlined';
import BlockOutlined from '@mui/icons-material/BlockOutlined';
import BugReportOutlined from '@mui/icons-material/BugReportOutlined';
import CalendarTodayOutlined from '@mui/icons-material/CalendarTodayOutlined';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined';
import DashboardOutlined from '@mui/icons-material/DashboardOutlined';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import DownloadOutlined from '@mui/icons-material/DownloadOutlined';
import FolderOffOutlined from '@mui/icons-material/FolderOffOutlined';
import FolderOpenOutlined from '@mui/icons-material/FolderOpenOutlined';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import GroupOutlined from '@mui/icons-material/GroupOutlined';
import HelpOutlineOutlined from '@mui/icons-material/HelpOutlineOutlined';
import HistoryOutlined from '@mui/icons-material/HistoryOutlined';
import InboxOutlined from '@mui/icons-material/InboxOutlined';
import InsightsOutlined from '@mui/icons-material/InsightsOutlined';
import LightModeOutlined from '@mui/icons-material/LightModeOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import LogoutOutlined from '@mui/icons-material/LogoutOutlined';
import MenuOpenOutlined from '@mui/icons-material/MenuOpenOutlined';
import MenuOutlined from '@mui/icons-material/MenuOutlined';
import PaletteOutlined from '@mui/icons-material/PaletteOutlined';
import PersonAddOutlined from '@mui/icons-material/PersonAddOutlined';
import PersonOffOutlined from '@mui/icons-material/PersonOffOutlined';
import PersonOutlineOutlined from '@mui/icons-material/PersonOutlineOutlined';
import PrintOutlined from '@mui/icons-material/PrintOutlined';
import RefreshOutlined from '@mui/icons-material/RefreshOutlined';
import SearchOffOutlined from '@mui/icons-material/SearchOffOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import ShieldOutlined from '@mui/icons-material/ShieldOutlined';
import TuneOutlined from '@mui/icons-material/TuneOutlined';
import UpdateOutlined from '@mui/icons-material/UpdateOutlined';
import VisibilityOutlined from '@mui/icons-material/VisibilityOutlined';
import WarningAmberOutlined from '@mui/icons-material/WarningAmberOutlined';

// The portal's icons: one name-based component so every place that shows an
// icon (navbar, breadcrumbs, chips, empty states, buttons) takes it from this
// one table. These used to be plain emoji, which each OS renders in its own
// fixed, full-colour emoji font — that's what made the navbar look like a
// rainbow instead of a themed app. An outlined Material icon fills with
// currentColor instead, so it always matches the surrounding text colour
// (neutral nav grey, brand orange on hover/active, danger red in an error
// chip, ...) and renders identically everywhere.
//
//   <Icon name="folder" />          inherits the surrounding text size
//   <Icon name="warning" size={30} /> explicit px size (used in empty states, tiles)
//
// To change an icon everywhere, change it here.
const GLYPHS = {
  account:     PersonOutlineOutlined,
  add:         AddOutlined,
  assign:      AssignmentOutlined,
  back:        ArrowBackOutlined,
  block:       BlockOutlined,
  branch:      AccountBalanceOutlined,
  bug:         BugReportOutlined,
  calendar:    CalendarTodayOutlined,
  chart:       BarChartOutlined,
  check:       CheckOutlined,
  chevron:     ChevronRightOutlined,
  dark:        DarkModeOutlined,
  dashboard:   DashboardOutlined,
  download:    DownloadOutlined,
  folder:      FolderOutlined,
  folderEmpty: FolderOffOutlined,
  folderOpen:  FolderOpenOutlined,
  help:        HelpOutlineOutlined,
  history:     HistoryOutlined,
  historyAlt:  UpdateOutlined,
  inbox:       InboxOutlined,
  insights:    InsightsOutlined,
  light:       LightModeOutlined,
  lock:        LockOutlined,
  logout:      LogoutOutlined,
  menu:        MenuOutlined,
  menuOpen:    MenuOpenOutlined,
  palette:     PaletteOutlined,
  person:      PersonOutlineOutlined,
  personAdd:   PersonAddOutlined,
  personOff:   PersonOffOutlined,
  print:       PrintOutlined,
  refresh:     RefreshOutlined,
  report:      DescriptionOutlined,
  settings:    SettingsOutlined,
  shield:      ShieldOutlined,
  searchOff:   SearchOffOutlined,
  tune:        TuneOutlined,
  users:       GroupOutlined,
  view:        VisibilityOutlined,
  warning:     WarningAmberOutlined,
};

// Arrows that point "back": mirror them in right-to-left languages (see ui.css).
const MIRRORED = new Set(['back']);

export default function Icon({ name, size, className = '', style }) {
  const Glyph = GLYPHS[name];
  if (!Glyph) return null;
  const classes = [className, MIRRORED.has(name) ? 'icon-flip' : ''].filter(Boolean).join(' ');
  return (
    <Glyph
      fontSize="inherit"
      className={classes || undefined}
      aria-hidden="true"
      style={{ fontSize: typeof size === 'number' ? size : undefined, flexShrink: 0, ...style }}
    />
  );
}
