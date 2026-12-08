-- Creates the DocySign database and lets the Windows account that runs
-- DocySign use it. DocySign creates its own tables on first start.
--
-- Run as a SQL Server administrator, for example:
--   sqlcmd -S .\SQLEXPRESS -E -C -i scripts\sql\create-database.sql -v ServiceLogin="NT AUTHORITY\SYSTEM"
--
-- ServiceLogin is the Windows account DocySign runs as: NT AUTHORITY\SYSTEM
-- for the scheduled task, or a service account such as DOMAIN\svc-docysign
-- or a gMSA (DOMAIN\gmsa-docysign$). No SQL password is needed: DocySign
-- signs in with Windows authentication (Trusted_Connection=yes).

:setvar DatabaseName DocySign

IF DB_ID(N'$(DatabaseName)') IS NULL
  CREATE DATABASE [$(DatabaseName)];
GO

IF SUSER_ID(N'$(ServiceLogin)') IS NULL
  CREATE LOGIN [$(ServiceLogin)] FROM WINDOWS;
GO

USE [$(DatabaseName)];
GO

IF USER_ID(N'$(ServiceLogin)') IS NULL
  CREATE USER [$(ServiceLogin)] FOR LOGIN [$(ServiceLogin)];
GO

-- db_owner on this database only, so DocySign can create and update its tables.
ALTER ROLE db_owner ADD MEMBER [$(ServiceLogin)];
GO
