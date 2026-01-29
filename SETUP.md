# WSL Foundation Setup Guide
## Next.js Code Intelligence MCP Server

This guide walks you through setting up your WSL environment for the code-intel MCP server.

---

## Prerequisites Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                    Required Components                                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│   WINDOWS SIDE                        WSL SIDE                              │
│   ────────────                        ────────                              │
│   ✓ WSL2 enabled                      ✓ Ubuntu 22.04/24.04                  │
│   ✓ .wslconfig (24GB RAM)             ✓ Docker Engine                       │
│   ✓ NVIDIA GPU Driver                 ✓ Docker Compose v2                   │
│                                       ✓ Ollama                              │
│                                       ✓ Node.js 20+ (for development)       │
│                                       ✓ Git                                 │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Part 1: Windows Configuration

### 1.1 WSL2 Installation

Open PowerShell as Administrator:

```powershell
# Check WSL version
wsl --version

# If WSL2 not installed, install it with Ubuntu
wsl --install -d Ubuntu-24.04

# If already installed, ensure WSL2 is default
wsl --set-default-version 2
```

### 1.2 WSL Memory Configuration

Create or edit the WSL configuration file:

```powershell
# Open notepad to edit .wslconfig
notepad "$env:USERPROFILE\.wslconfig"
```

Add the following content (adjust based on your total RAM):

```ini
[wsl2]
memory=24GB
swap=8GB
processors=8
localhostForwarding=true
```

**Memory Guidelines:**
| Total RAM | WSL Allocation | Note |
|-----------|----------------|------|
| 32GB | 16GB | Conservative |
| 48GB | 24GB | Recommended |
| 64GB | 32GB | Generous |

Apply changes:

```powershell
# Restart WSL to apply memory settings
wsl --shutdown
wsl
```

### 1.3 NVIDIA Driver (Windows)

Your Windows NVIDIA driver automatically provides CUDA support to WSL2. Ensure it's up to date:

```powershell
# Check current driver version
nvidia-smi
```

If needed, download the latest driver from: https://www.nvidia.com/download/index.aspx

> **Note**: You do NOT need to install CUDA toolkit in WSL. The Windows driver handles GPU passthrough automatically.

---

## Part 2: WSL Setup

Open your WSL terminal (Ubuntu) and run the following commands.

### 2.1 System Update

```bash
# Update package lists and upgrade existing packages
sudo apt update && sudo apt upgrade -y
```

### 2.2 Essential Tools

```bash
# Install essential build tools and utilities
sudo apt install -y \
    curl \
    wget \
    git \
    build-essential \
    ca-certificates \
    gnupg \
    lsb-release \
    unzip \
    jq
```

### 2.3 Docker Engine

```bash
# Add Docker's official GPG key
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

# Add Docker repository
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

# Install Docker
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Add your user to docker group (eliminates need for sudo)
sudo usermod -aG docker $USER

# Apply group changes immediately (or log out and back in)
newgrp docker
```

Verify Docker installation:

```bash
# Check versions
docker --version
docker compose version

# Test Docker works without sudo
docker run hello-world
```

### 2.4 Ollama

```bash
# Install Ollama
curl -fsSL https://ollama.com/install.sh | sh

# Verify installation
ollama --version
```

Pull the required models:

```bash
# Pull embedding model (~274 MB)
ollama pull nomic-embed-text

# Pull code analysis model (~4.7 GB)
ollama pull qwen2.5-coder:7b
```

Test Ollama with GPU:

```bash
# Start Ollama server (if not already running)
ollama serve &

# Test the model - should respond quickly if GPU is working
ollama run qwen2.5-coder:7b "Write a hello world React component"

# Check GPU usage while Ollama is running
nvidia-smi
```

### 2.5 Node.js 20

We recommend using `nvm` (Node Version Manager) for easy version management:

```bash
# Install nvm
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash

# Reload shell configuration
source ~/.bashrc

# Install Node.js 20
nvm install 20
nvm use 20
nvm alias default 20

# Verify installation
node --version   # Should show v20.x.x
npm --version    # Should show 10.x.x
```

### 2.6 Verify GPU Access

```bash
# Check NVIDIA GPU is visible in WSL
nvidia-smi
```

Expected output:
```
+-----------------------------------------------------------------------------+
| NVIDIA-SMI 5xx.xx       Driver Version: 5xx.xx       CUDA Version: 12.x     |
|-------------------------------+----------------------+----------------------+
| GPU  Name        Persistence-M| Bus-Id        Disp.A | Volatile Uncorr. ECC |
| Fan  Temp  Perf  Pwr:Usage/Cap|         Memory-Usage | GPU-Util  Compute M. |
|===============================+======================+======================|
|   0  NVIDIA GeForce ...  On   | 00000000:xx:00.0  On |                  N/A |
| xx%   xxC    P8    xxW / xxxW |   xxxMiB / 12288MiB  |      x%      Default |
+-------------------------------+----------------------+----------------------+
```

---

## Part 3: Project Setup

### 3.1 Create Directory Structure

```bash
# Create project directories
mkdir -p ~/projects              # Your Next.js projects go here
mkdir -p ~/code-intel            # This MCP server project

# Navigate to project directory
cd ~/code-intel
```

### 3.2 Clone or Initialize Project

```bash
# If cloning from repository
git clone <repository-url> ~/code-intel
cd ~/code-intel

# Or if starting fresh
cd ~/code-intel
git init
```

### 3.3 Shell Aliases (Optional but Recommended)

Add these to your `~/.bashrc` for convenience:

```bash
# Edit bashrc
nano ~/.bashrc
```

Add at the end:

```bash
# Code Intel aliases
alias ollama-start='ollama serve &'
alias code-intel-up='cd ~/code-intel && docker compose up -d'
alias code-intel-down='cd ~/code-intel && docker compose down'
alias code-intel-logs='cd ~/code-intel && docker compose logs -f'
alias code-intel-status='docker ps && echo "" && ollama list'

# Combined start command
alias dev-start='ollama serve & sleep 2 && cd ~/code-intel && docker compose up -d && echo "Ready!"'
```

Apply changes:

```bash
source ~/.bashrc
```

---

## Part 4: Verification

### 4.1 Verification Script

Create a verification script:

```bash
cat > ~/verify-setup.sh << 'EOF'
#!/bin/bash

echo "╔══════════════════════════════════════════════════════════╗"
echo "║         WSL Foundation Verification                       ║"
echo "╚══════════════════════════════════════════════════════════╝"
echo ""

# Check memory
echo "1. Memory Allocation:"
echo "   $(free -h | grep Mem | awk '{print "Total: " $2 ", Used: " $3 ", Available: " $7}')"
echo ""

# Check Docker
echo "2. Docker:"
if command -v docker &> /dev/null; then
    echo "   ✓ $(docker --version)"
    echo "   ✓ Docker Compose $(docker compose version --short)"
else
    echo "   ✗ Docker not installed"
fi
echo ""

# Check Ollama
echo "3. Ollama:"
if command -v ollama &> /dev/null; then
    echo "   ✓ $(ollama --version)"
    echo "   Models installed:"
    ollama list 2>/dev/null | while read line; do echo "     $line"; done
else
    echo "   ✗ Ollama not installed"
fi
echo ""

# Check Node.js
echo "4. Node.js:"
if command -v node &> /dev/null; then
    echo "   ✓ Node.js $(node --version)"
    echo "   ✓ npm $(npm --version)"
else
    echo "   ✗ Node.js not installed"
fi
echo ""

# Check GPU
echo "5. NVIDIA GPU:"
if command -v nvidia-smi &> /dev/null; then
    gpu_info=$(nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader 2>/dev/null)
    if [ -n "$gpu_info" ]; then
        echo "   ✓ $gpu_info"
    else
        echo "   ✗ GPU not accessible"
    fi
else
    echo "   ✗ nvidia-smi not found"
fi
echo ""

# Check Git
echo "6. Git:"
if command -v git &> /dev/null; then
    echo "   ✓ $(git --version)"
else
    echo "   ✗ Git not installed"
fi
echo ""

# Summary
echo "════════════════════════════════════════════════════════════"
echo "Verification complete!"
echo ""
EOF

chmod +x ~/verify-setup.sh
```

Run the verification:

```bash
~/verify-setup.sh
```

### 4.2 Expected Output

```
╔══════════════════════════════════════════════════════════════╗
║         WSL Foundation Verification                           ║
╚══════════════════════════════════════════════════════════════╝

1. Memory Allocation:
   Total: 24Gi, Used: 2.1Gi, Available: 21Gi

2. Docker:
   ✓ Docker version 24.0.x, build xxxxxxx
   ✓ Docker Compose 2.x.x

3. Ollama:
   ✓ ollama version 0.x.x
   Models installed:
     NAME                    SIZE
     nomic-embed-text        274 MB
     qwen2.5-coder:7b        4.7 GB

4. Node.js:
   ✓ Node.js v20.x.x
   ✓ npm 10.x.x

5. NVIDIA GPU:
   ✓ NVIDIA GeForce RTX xxxx, 12288 MiB, 5xx.xx

6. Git:
   ✓ git version 2.x.x

════════════════════════════════════════════════════════════════
Verification complete!
```

---

## Part 5: Quick Reference

### Daily Startup

```bash
# Option 1: Using aliases (if configured)
dev-start

# Option 2: Manual commands
ollama serve &                           # Start Ollama
cd ~/code-intel && docker compose up -d  # Start containers
```

### Check Status

```bash
# Check running containers
docker ps

# Check Ollama models
ollama list

# Check GPU usage
nvidia-smi

# Check memory usage
free -h
```

### Stop Everything

```bash
# Stop containers
cd ~/code-intel && docker compose down

# Stop Ollama (find and kill process)
pkill ollama
```

---

## Troubleshooting

### Docker Issues

| Issue | Solution |
|-------|----------|
| `permission denied` | Run `newgrp docker` or logout/login |
| `Cannot connect to Docker daemon` | Run `sudo service docker start` |
| `docker compose` not found | Ensure docker-compose-plugin is installed |

### Ollama Issues

| Issue | Solution |
|-------|----------|
| Slow response | Check `nvidia-smi` - GPU should be in use |
| `connection refused` | Run `ollama serve &` first |
| Model not found | Run `ollama pull <model-name>` |

### GPU Issues

| Issue | Solution |
|-------|----------|
| `nvidia-smi` not found | Update Windows NVIDIA driver |
| GPU not visible in WSL | Restart WSL with `wsl --shutdown` |
| CUDA errors | Ensure Windows driver is latest version |

### Memory Issues

| Issue | Solution |
|-------|----------|
| Less RAM than configured | Check `.wslconfig` is in correct location |
| OOM errors | Reduce `shared_buffers` in docker-compose.yml |
| Swap usage high | Increase swap in `.wslconfig` |

### WSL Issues

| Issue | Solution |
|-------|----------|
| WSL won't start | Run `wsl --shutdown` then `wsl` |
| Network issues | Check `localhostForwarding=true` in `.wslconfig` |
| Slow file access | Keep project files in WSL filesystem (`~/`), not `/mnt/c/` |

---

## Next Steps

Once verification passes:

1. Review the [Design Blueprint](./DESIGN_BLUEPRINT_V2.md)
2. Build the Docker containers: `docker compose build`
3. Start the services: `docker compose up -d`
4. Run initial indexing on your project

---

## Version History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | January 2025 | Initial setup guide |

---

*This guide is part of the Next.js Code Intelligence MCP Server project.*
