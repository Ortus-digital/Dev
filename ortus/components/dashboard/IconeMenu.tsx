'use client';

import { usePathname } from 'next/navigation';
import {
  type LucideIcon,
  BarChart3 as BaseBarChart3,
  Building2 as BaseBuilding2,
  Calendar as BaseCalendar,
  Check as BaseCheck,
  CheckSquare as BaseCheckSquare,
  ChevronLeft as BaseChevronLeft,
  ChevronRight as BaseChevronRight,
  ChevronsUpDown as BaseChevronsUpDown,
  CircleHelp as BaseCircleHelp,
  ClipboardList as BaseClipboardList,
  Compass as BaseCompass,
  CreditCard as BaseCreditCard,
  DollarSign as BaseDollarSign,
  FileText as BaseFileText,
  Globe as BaseGlobe,
  House as BaseHouse,
  LayoutDashboard as BaseLayoutDashboard,
  Mail as BaseMail,
  MessageCircle as BaseMessageCircle,
  MessagesSquare as BaseMessagesSquare,
  Settings as BaseSettings,
  ShieldAlert as BaseShieldAlert,
  ShieldCheck as BaseShieldCheck,
  Smile as BaseSmile,
  User as BaseUser,
  Users as BaseUsers,
} from 'lucide-react';
import {
  type TablerIcon,
  IconBrandWhatsapp,
  IconBuildingHospital,
  IconCalendarEvent,
  IconChartBar,
  IconCheck,
  IconChecklist,
  IconChevronLeft,
  IconChevronRight,
  IconClipboardList,
  IconCreditCard,
  IconDental,
  IconFileInvoice,
  IconHelpCircle,
  IconHome2,
  IconLayoutDashboardFilled,
  IconMail,
  IconMessages,
  IconSearch,
  IconSelector,
  IconSettings,
  IconShieldLock,
  IconUser,
  IconUsers,
  IconUsersGroup,
  IconWallet,
  IconWorld,
} from '@tabler/icons-react';

type Props = {
  size: number;
  strokeWidth?: number;
  className?: string;
};

// Os dois menus são compartilhados. Só a visão geral adota os pictogramas do painel.
function iconeMenu(Original: LucideIcon, Painel: TablerIcon) {
  return function Icone({ size, strokeWidth, className }: Props) {
    const noPainel = usePathname() === '/dashboard';
    return noPainel
      ? <Painel size={Math.min(size, 18)} stroke={1.65} className={className} aria-hidden />
      : <Original size={size} strokeWidth={strokeWidth} className={className} />;
  };
}

export const BarChart3 = iconeMenu(BaseBarChart3, IconChartBar);
export const Building2 = iconeMenu(BaseBuilding2, IconBuildingHospital);
export const Calendar = iconeMenu(BaseCalendar, IconCalendarEvent);
export const Check = iconeMenu(BaseCheck, IconCheck);
export const CheckSquare = iconeMenu(BaseCheckSquare, IconChecklist);
export const ChevronLeft = iconeMenu(BaseChevronLeft, IconChevronLeft);
export const ChevronRight = iconeMenu(BaseChevronRight, IconChevronRight);
export const ChevronsUpDown = iconeMenu(BaseChevronsUpDown, IconSelector);
export const CircleHelp = iconeMenu(BaseCircleHelp, IconHelpCircle);
export const ClipboardList = iconeMenu(BaseClipboardList, IconClipboardList);
export const Compass = iconeMenu(BaseCompass, IconSearch);
export const CreditCard = iconeMenu(BaseCreditCard, IconCreditCard);
export const DollarSign = iconeMenu(BaseDollarSign, IconWallet);
export const FileText = iconeMenu(BaseFileText, IconFileInvoice);
export const Globe = iconeMenu(BaseGlobe, IconWorld);
export const House = iconeMenu(BaseHouse, IconHome2);
export const LayoutDashboard = iconeMenu(BaseLayoutDashboard, IconLayoutDashboardFilled);
export const Mail = iconeMenu(BaseMail, IconMail);
export const MessageCircle = iconeMenu(BaseMessageCircle, IconBrandWhatsapp);
export const MessagesSquare = iconeMenu(BaseMessagesSquare, IconMessages);
export const Settings = iconeMenu(BaseSettings, IconSettings);
export const ShieldAlert = iconeMenu(BaseShieldAlert, IconShieldLock);
export const ShieldCheck = iconeMenu(BaseShieldCheck, IconUsersGroup);
export const Smile = iconeMenu(BaseSmile, IconDental);
export const User = iconeMenu(BaseUser, IconUser);
export const Users = iconeMenu(BaseUsers, IconUsers);
