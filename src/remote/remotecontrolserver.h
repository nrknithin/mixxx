#pragma once

// AI-generated code (Claude, an AI agent): start. Review before use or submission.

#include <QHash>
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <memory>

#include "preferences/usersettings.h"

class QTcpServer;
class QTcpSocket;
class ControlProxy;
class PlayerManager;

/// Local-only control server so external tools (such as the Claude MCP
/// server in tools/mixxx-mcp) can drive Mixxx.
///
/// Protocol: newline-delimited JSON over TCP on 127.0.0.1.
/// Each request is one JSON object with an "id" and a "cmd"; each
/// response echoes the "id" and carries "ok" plus a result or an "error".
///
/// Commands:
///   ping                                   -> {version, numDecks}
///   auth   {token}                         -> {} (only when a token is configured)
///   get    {controls: [[group, key], ...]} -> {values: [number|null, ...]}
///   set    {controls: [[group, key, value], ...]} -> {applied: n}
///   load   {group, location, play}         -> {}
///   track  {group}                         -> {loaded, trackId, artist, title, ...}
///   list   {group?}                        -> {controls: [[group, key], ...]}
///
/// Settings (mixxx.cfg):
///   [RemoteControl] Enabled  (default 1)
///   [RemoteControl] Port     (default 47800)
///   [RemoteControl] Token    (default empty = no auth)
class RemoteControlServer : public QObject {
    Q_OBJECT
  public:
    RemoteControlServer(UserSettingsPointer pConfig,
            std::shared_ptr<PlayerManager> pPlayerManager,
            QObject* pParent = nullptr);
    ~RemoteControlServer() override;

    bool start();

  private slots:
    void slotNewConnection();

  private:
    void handleLine(QTcpSocket* pSocket, const QByteArray& line);
    QJsonObject dispatch(QTcpSocket* pSocket, const QJsonObject& request);
    ControlProxy* proxyFor(const QString& group, const QString& key);

    UserSettingsPointer m_pConfig;
    std::shared_ptr<PlayerManager> m_pPlayerManager;
    QTcpServer* m_pServer;
    QString m_token;
    QHash<QString, ControlProxy*> m_proxies;
    QHash<QTcpSocket*, QByteArray> m_buffers;
    QHash<QTcpSocket*, bool> m_authed;
};

// AI-generated code (Claude, an AI agent): end.
